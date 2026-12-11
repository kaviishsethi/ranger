import { PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";
import type { AgentState } from "../engine/agent";
import { positionAmounts } from "../engine/lp-math";
import type { AgentReceipt, MarketFrame, PolicyConfig } from "../lib/types";
import { fetchJupiterQuote } from "../solana/jupiter";
import { buildUnsignedDlmmCloseTx, buildUnsignedDlmmOpenTx } from "../solana/meteora-dlmm";
import { buildUnsignedDlmmProProposal } from "../solana/meteora-dlmm-pro";
import { buildUnsignedMemoTransaction } from "../solana/memo";
import { createSolanaConnection, simulateBase64Transaction } from "../solana/rpc";
import { atomicTokenAmount } from "./live-market";
import type { RuntimeProposal } from "./runtime-store";

type ProposedTransaction = RuntimeProposal["transactions"][number];
const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface ProposalContext {
  owner?: PublicKey;
  positionSigners: PublicKey[];
  managedPositions: PublicKey[];
  withdrawable?: { x: bigint; y: bigint };
  positionReadFailed?: boolean;
  forbidSwap?: boolean;
  simulate: boolean;
}

export async function buildUnsignedProposal(input: {
  frame: MarketFrame;
  receipt: AgentReceipt;
  before: AgentState;
  after: AgentState;
  policy: PolicyConfig;
  context: ProposalContext;
}, connection?: Connection): Promise<RuntimeProposal> {
  const { receipt, frame, before, after, policy, context } = input;
  const { owner, positionSigners, managedPositions } = context;
  const { pool, bar } = frame;
  if (!owner) return { status: "incomplete", transactions: [], message: "Configure SOLANA_OWNER_PUBKEY to build unsigned Solana transactions." };
  connection ??= createSolanaConnection();
  let memo: ProposedTransaction;
  try {
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    memo = { ...buildUnsignedMemoTransaction(receipt.memo, owner, blockhash), kind: "memo" };
  } catch {
    return { status: "incomplete", transactions: [], message: "Solana RPC could not prepare the unsigned memo." };
  }

  const transactions: ProposedTransaction[] = [];
  let status: RuntimeProposal["status"] = "unsigned";
  let message: string | undefined;
  try {
    const stockExecutionDisabled = pool.assetClass === "tokenized_stock" && !policy.allowTokenizedStocksLive;
    if (stockExecutionDisabled || receipt.action.kind === "skip_policy") {
      status = "memo_only";
      if (stockExecutionDisabled) message = "Owner policy limits tokenized-stock proposals to receipt memos.";
    } else {
      if (context.positionReadFailed || (!before.position && managedPositions.length)) {
        throw new Error("Solana RPC could not verify the owner's on-chain positions for this proposal.");
      }
      if ("lowerBinId" in receipt.action) {
        if (receipt.action.capitalUsd > policy.maxCapitalPerPoolUsd) {
          throw new Error("Proposed capital exceeds the owner’s per-pool limit.");
        }
        if (!positionSigners.length) throw new Error("Configure owner-controlled position signer public keys.");
      }
      if (before.position && managedPositions.length === 0) {
        throw new Error("No active on-chain position registered for withdrawal.");
      }
      for (const position of managedPositions) {
        const close = pool.dex === "meteora-dlmm-pro"
          ? await buildUnsignedDlmmProProposal({ kind: "close", pool, owner, nftMint: position }, connection)
          : await buildUnsignedDlmmCloseTx({ poolAddress: pool.address, owner, position }, connection);
        const { additionalTransactions, base64Tx, instructionsCount, summary } = close;
        transactions.push({ base64Tx, instructionsCount, summary, kind: "meteora" },
          ...additionalTransactions.map((tx) => ({ ...tx, kind: "meteora" as const })));
      }

      const idle = before.idle ?? { x: 0, y: 0 };
      let x = context.withdrawable?.x ?? atomicTokenAmount(idle.x, pool.tokenX.decimals);
      let y = context.withdrawable?.y ?? atomicTokenAmount(idle.y, pool.tokenY.decimals);
      const swapped = async (inputMint: string, outputMint: string, amount: bigint) => {
        if (context.forbidSwap) throw new Error("The asset mandate prohibits swaps.");
        const result = await fetchJupiterQuote({
          inputMint, outputMint, amount, ownerPubkey: owner.toBase58(), policy,
        }).catch(() => { throw new Error("Jupiter could not prepare the proposed swap."); });
        if (!result.withinPolicy || !result.swapBase64Tx) {
          throw new Error(`Jupiter swap estimate ${result.estimatedCostBps.toFixed(1)} bps exceeds the policy cap.`);
        }
        const tx = VersionedTransaction.deserialize(Buffer.from(result.swapBase64Tx, "base64"));
        transactions.push({
          base64Tx: result.swapBase64Tx, instructionsCount: tx.message.compiledInstructions.length,
          summary: `Swap ${amount} base units via Jupiter within the ${policy.maxSwapCostBps} bps cap`, kind: "jupiter",
        });
        const minimum = result.quote.otherAmountThreshold;
        if (typeof minimum !== "string" || !/^\d+$/.test(minimum)) throw new Error("Jupiter omitted the minimum swap output.");
        return BigInt(minimum);
      };

      if ("lowerBinId" in receipt.action && after.position) {
        const { lowerBinId, upperBinId } = receipt.action;
        const slippageBps = Math.min(25, Math.floor(policy.maxSwapCostBps));
        const desired = positionAmounts(after.position, bar.close);
        const desiredX = context.forbidSwap && desired.y === 0 ? x : atomicTokenAmount(desired.x, pool.tokenX.decimals);
        const desiredY = atomicTokenAmount(desired.y, pool.tokenY.decimals);
        if (pool.tokenY.address === usdc) {
          y += atomicTokenAmount(Math.max(0, before.cashUsd - after.cashUsd), pool.tokenY.decimals);
        }
        if (x < desiredX && y > desiredY) {
          x += await swapped(pool.tokenY.address, pool.tokenX.address, y - desiredY);
          y = desiredY;
        } else if (y < desiredY && x > desiredX) {
          y += await swapped(pool.tokenX.address, pool.tokenY.address, x - desiredX);
          x = desiredX;
        }
        const amountX = x < desiredX ? x : desiredX;
        const amountY = y < desiredY ? y : desiredY;
        let open;
        if (pool.dex === "meteora-dlmm-pro") {
          const [nftMint] = positionSigners;
          if (!nftMint) throw new Error("Configure an owner-controlled position NFT mint public key.");
          open = await buildUnsignedDlmmProProposal({
            kind: "open", pool, owner, nftMint, lowerTickId: lowerBinId, upperTickId: upperBinId, amountX, amountY,
          }, connection);
        } else {
          open = await buildUnsignedDlmmOpenTx({
            poolAddress: pool.address, owner, positionSigners, lowerBinId, upperBinId, amountX, amountY, slippageBps,
          }, connection);
        }
        const { additionalTransactions, base64Tx, instructionsCount, summary } = open;
        transactions.push({ base64Tx, instructionsCount, summary, kind: "meteora" },
          ...additionalTransactions.map((tx) => ({ ...tx, kind: "meteora" as const })));
      } else if (receipt.action.kind === "exit_danger" && !after.idle) {
        if (!managedPositions.length) throw new Error("No active on-chain position registered for withdrawal.");
        if (x > 0n && pool.tokenX.address !== usdc) await swapped(pool.tokenX.address, usdc, x);
        if (y > 0n && pool.tokenY.address !== usdc) await swapped(pool.tokenY.address, usdc, y);
      }
    }
  } catch (error) {
    transactions.length = 0;
    status = "incomplete";
    message = error instanceof Error && /^(This range|Configure|Solana RPC could not verify|No active on-chain position|Jupiter |Proposed capital)/.test(error.message)
      ? error.message : "Meteora could not build the complete unsigned transaction sequence.";
  }

  transactions.push(memo);
  if (context.simulate) {
    // Later legs can depend on accounts created by earlier legs, so preview the first transaction only.
    const first = transactions[0];
    try {
      const simulation = await simulateBase64Transaction(first.base64Tx, connection);
      first.simulation = { err: simulation.err, unitsConsumed: simulation.unitsConsumed };
    } catch {
      first.simulation = { err: "Solana RPC simulation unavailable" };
    }
  }
  return { status, transactions, message };
}
