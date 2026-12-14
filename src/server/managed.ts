import { createRequire } from "node:module";
import BN from "bn.js";
import { LAMPORTS_PER_SOL, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { createAgentState, evaluatePositionStep, type AgentState } from "../engine/agent";
import { positionValueUsd } from "../engine/lp-math";
import { resolveEffectivePolicy } from "../engine/policy";
import { cryptoMajor, manageablePair, manageablePool } from "../lib/crypto-majors";
import { getPoolByAddress } from "../lib/pools";
import type { PolicyConfig, PoolDescriptor } from "../lib/types";
import { encodeReceiptMemo } from "../solana/memo";
import { buildUnsignedDlmmCloseTx, fetchDlmmOwnerPositions } from "../solana/meteora-dlmm";
import { createSolanaConnection } from "../solana/rpc";
import { buildUnsignedProposal } from "./agent-proposal";
import { markOnchainPosition } from "./agent-runner";
import { createLiveMarketReader } from "./live-market";
import { RuntimeInputError, runtimeStore, type RuntimeProposal } from "./runtime-store";

const require = createRequire(import.meta.url);
const dlmm = require("@meteora-ag/dlmm") as typeof import("@meteora-ag/dlmm") & typeof import("@meteora-ag/dlmm").default;
const { getPositionRentExemption } = dlmm;
const SOL_MINT = "So11111111111111111111111111111111111111112";
const FEE_BUFFER_SOL = 0.02;

// The wallet owner signs every transaction in Phantom. Ranger never holds a key, so the owner
// chose no capital cap: the deposit itself is the limit.
const UNCAPPED = Number.MAX_SAFE_INTEGER;

type Transactions = RuntimeProposal["transactions"];
/** The range a move opens, in pair units (tokenY per tokenX), for a plain-language summary. */
export interface ManagedPlan { valueUsd: number; lowerPrice: number; upperPrice: number; solUsd: number | null }
export interface ManagedMove { kind: string; reason: string; transactions: Transactions; rentSol: number; plan?: ManagedPlan }
export interface ManagedStatus {
  poolAddress: string;
  name: string;
  positions: string[];
  price: number;
  lowerPrice: number;
  upperPrice: number;
  inRange: boolean;
  valueUsd: number;
  // A hold or a skipped move explains itself here; a move to approve carries transactions.
  note: string | null;
  move: ManagedMove | null;
  // Present when Ranger's agent wallet holds the deposit and signs its own moves.
  agent?: { wallet: string; status: string; checkedAt: number | null; activity: { ts: number; text: string; signature?: string; failed?: boolean }[] };
}

const UNMANAGEABLE = "Ranger manages deposits in classic Meteora DLMM pools that pair two crypto majors (SOL, cbBTC, WBTC, WETH, USDC, USDT, JUP).";

/** A tracked pool keeps its descriptor; any other classic DLMM pool of two majors is described from its on-chain account. */
export async function managedPool(address: unknown): Promise<PoolDescriptor> {
  const key = publicKey(address, "Pool");
  const tracked = getPoolByAddress(key.toBase58());
  if (tracked) {
    if (!manageablePool(tracked)) throw new RuntimeInputError(UNMANAGEABLE);
    return tracked;
  }
  let mints: [string, string];
  try {
    const pair = await dlmm.create(createSolanaConnection(), key);
    mints = [pair.lbPair.tokenXMint.toBase58(), pair.lbPair.tokenYMint.toBase58()];
  } catch {
    throw new RuntimeInputError(UNMANAGEABLE);
  }
  const [x, y] = mints.map((mint) => cryptoMajor(mint));
  if (!x || !y || !manageablePair(...mints)) throw new RuntimeInputError(UNMANAGEABLE);
  const token = ({ mint, symbol, decimals }: NonNullable<typeof x>) => ({ address: mint, symbol, decimals });
  return {
    address: key.toBase58(), name: `${x.symbol} / ${y.symbol}`, dex: "meteora-dlmm", category: "crypto", assetClass: "crypto",
    tokenX: token(x), tokenY: token(y), pairInUsd: y.symbol === "USDC" || y.symbol === "USDT",
  };
}

export function publicKey(value: unknown, label: string): PublicKey {
  try {
    if (typeof value === "string") return new PublicKey(value);
  } catch { /* fall through */ }
  throw new RuntimeInputError(`${label} must be a Solana public key.`);
}

function signerKeys(value: unknown): PublicKey[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) {
    throw new RuntimeInputError("Provide between one and eight new position signer public keys.");
  }
  return value.map((key) => publicKey(key, "Position signer"));
}

export function uncapped(policy: PolicyConfig, pool: PoolDescriptor): PolicyConfig {
  const { strategyProfiles: _profiles, ...effective } = resolveEffectivePolicy(policy, pool.address);
  void _profiles;
  // Depositing into a pool is the owner's choice to allow it.
  return { ...effective, maxCapitalPerPoolUsd: UNCAPPED, allowedPoolAddresses: [...effective.allowedPoolAddresses, pool.address] };
}

export async function readMarket(pool: PoolDescriptor, policy: PolicyConfig) {
  const ts = Math.floor(Date.now() / 3_600_000) * 3600;
  return createLiveMarketReader(ts, policy)(pool, "live");
}

export async function propose(input: {
  pool: PoolDescriptor; owner: PublicKey; signers: PublicKey[]; before: AgentState; policy: PolicyConfig;
  frame: Awaited<ReturnType<typeof readMarket>>["frame"]; managed: PublicKey[]; withdrawable?: { x: bigint; y: bigint };
}) {
  const { frame, before, policy } = input;
  const step = evaluatePositionStep(before, frame, policy);
  const receipt = step.receipt;
  if (!receipt || receipt.action.kind === "skip_policy") return { step, move: null, note: receipt?.reason ?? null };
  receipt.memo = encodeReceiptMemo(receipt);
  const proposal = await buildUnsignedProposal({
    frame, receipt, before, after: step.nextState, policy,
    context: {
      owner: input.owner, positionSigners: input.signers, managedPositions: input.managed,
      withdrawable: input.withdrawable, simulate: true,
    },
  });
  if (proposal.status !== "unsigned") return { step, move: null, note: proposal.message ?? "Ranger could not prepare this move." };
  const failed = proposal.transactions[0]?.simulation?.err;
  if (failed) {
    return { step, move: null, note: "Solana rejected the first transaction in simulation. Check that the wallet holds the tokens plus about 0.1 SOL for fees and account rent." };
  }
  const action = receipt.action;
  const bins = "lowerBinId" in action ? action.upperBinId - action.lowerBinId + 1 : 0;
  const rentSol = bins ? await getPositionRentExemption(createSolanaConnection(), new BN(bins)) / LAMPORTS_PER_SOL : 0;
  const { pool } = input;
  const solUsd = pool.tokenX.address === SOL_MINT ? frame.bar.usdClose : pool.tokenY.address === SOL_MINT ? frame.bar.quoteUsd : null;
  const plan = "lowerPrice" in action
    ? { valueUsd: action.capitalUsd, lowerPrice: action.lowerPrice, upperPrice: action.upperPrice, solUsd } : undefined;
  return { step, move: { kind: action.kind, reason: receipt.reason, transactions: proposal.transactions, rentSol, plan }, note: null };
}

/** Plans a deposit; `extraSol` is what the paying wallet keeps beyond rent (fees, or an agent wallet's gas). */
export async function prepareDeposit(body: Record<string, unknown>, extraSol = FEE_BUFFER_SOL) {
  const owner = publicKey(body.owner, "Owner");
  const pool = await managedPool(body.poolAddress);
  const amount = Number(body.amount);
  const side = body.mint === pool.tokenX.address ? "x" : body.mint === pool.tokenY.address ? "y" : null;
  if (!side) throw new RuntimeInputError("Choose one of the pool's two tokens to deposit.");
  if (!Number.isFinite(amount) || amount <= 0) throw new RuntimeInputError("Enter an amount greater than zero.");
  if (runtimeStore.readManaged(owner.toBase58())[pool.address]) {
    throw new RuntimeInputError("Ranger already manages a position for this wallet in this pool. Withdraw it before depositing again.");
  }
  const policy = uncapped(runtimeStore.readPolicy(), pool);
  const signers = signerKeys(body.signers);
  const [{ frame }, lamports] = await Promise.all([readMarket(pool, policy), createSolanaConnection().getBalance(owner)]);
  const plan = (size: number) => propose({
    pool, owner, signers, policy, frame, managed: [],
    before: createAgentState(pool.address, 0, side === "x" ? { x: size, y: 0 } : { x: 0, y: size }),
  });
  let { move, note } = await plan(amount);
  if (!move) return { poolAddress: pool.address, move, note: note ?? "Ranger is holding: no entry right now." };
  const balanceSol = lamports / LAMPORTS_PER_SOL;
  const reserveSol = move.rentSol + extraSol;
  const isSol = body.mint === SOL_MINT;
  let deposit = amount;
  // Rent follows the range, not the amount, so a SOL deposit that runs into it shrinks to fit (Max lands here).
  // A small margin absorbs the rent moving a few bins when the range is re-planned at the new size.
  const fit = Math.floor((balanceSol - reserveSol - 0.005) * 1e6) / 1e6;
  if (isSol && amount + reserveSol > balanceSol && fit >= 0.01) {
    deposit = fit;
    ({ move, note } = await plan(fit));
    if (!move) return { poolAddress: pool.address, move, note: note ?? "Ranger is holding: no entry right now." };
  }
  const neededSol = (isSol ? deposit : 0) + reserveSol;
  if (balanceSol < neededSol) {
    return { poolAddress: pool.address, move: null, note: `This pool needs ${reserveSol.toFixed(3)} SOL for refundable position rent and fees` +
      `${isSol ? " on top of the deposit" : ""}. The wallet holds ${balanceSol.toFixed(4)} SOL.` };
  }
  return { poolAddress: pool.address, move, note: null, amount: deposit };
}

export async function checkManaged(body: Record<string, unknown>): Promise<ManagedStatus[]> {
  const owner = publicKey(body.owner, "Owner");
  const signers = signerKeys(body.signers);
  const connection = createSolanaConnection();
  const results = await Promise.all(Object.entries(runtimeStore.readManaged(owner.toBase58())).map(async ([address, recorded]) => {
    const pool = await managedPool(address);
    const policy = uncapped(runtimeStore.readPolicy(), pool);
    const [{ frame, currentPrice }, onchain] = await Promise.all([
      readMarket(pool, policy), fetchDlmmOwnerPositions(pool.address, owner, connection),
    ]);
    const data = onchain.data.filter(({ publicKey }) => recorded.includes(publicKey.toBase58()));
    if (!data.length) {
      // The owner withdrew outside Ranger.
      await runtimeStore.setManaged(owner.toBase58(), pool.address, []);
      return null;
    }
    const marked = markOnchainPosition(data, frame, currentPrice);
    const { move, note } = await propose({
      pool, owner, signers, before: marked.state, policy, frame,
      managed: data.map(({ publicKey }) => publicKey), withdrawable: marked.withdrawable,
    });
    const position = marked.state.position!;
    return {
      poolAddress: pool.address, name: pool.name, positions: data.map(({ publicKey }) => publicKey.toBase58()),
      price: currentPrice, lowerPrice: marked.range.lowerPrice, upperPrice: marked.range.upperPrice,
      inRange: currentPrice >= marked.range.lowerPrice && currentPrice <= marked.range.upperPrice,
      valueUsd: positionValueUsd(position, currentPrice, frame.bar.quoteUsd), note, move,
    } satisfies ManagedStatus;
  }));
  return results.filter((status) => status !== null);
}

export async function prepareWithdraw(body: Record<string, unknown>) {
  const owner = publicKey(body.owner, "Owner");
  const pool = await managedPool(body.poolAddress);
  const recorded = runtimeStore.readManaged(owner.toBase58())[pool.address] ?? [];
  if (!recorded.length) throw new RuntimeInputError("Ranger does not manage a position for this wallet in this pool.");
  const connection = createSolanaConnection();
  const transactions: Transactions = [];
  for (const position of recorded) {
    const close = await buildUnsignedDlmmCloseTx({ poolAddress: pool.address, owner, position: new PublicKey(position) }, connection);
    transactions.push({ ...close, kind: "meteora" }, ...close.additionalTransactions.map((tx) => ({ ...tx, kind: "meteora" as const })));
  }
  return { poolAddress: pool.address, move: { kind: "withdraw", reason: "Withdraw all liquidity and fees to your wallet. Position rent is refunded.", transactions, rentSol: 0 } };
}

async function confirm(connection: ReturnType<typeof createSolanaConnection>, signature: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    if (status?.err) throw new Error("failed");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("timeout");
}

/** Relays the owner's signed sequence in order, then records which positions Ranger now manages. */
export async function sendSigned(body: Record<string, unknown>) {
  const owner = publicKey(body.owner, "Owner");
  const pool = await managedPool(body.poolAddress);
  const raw = body.transactions;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 24 || raw.some((tx) => typeof tx !== "string")) {
    throw new RuntimeInputError("Provide the signed transactions in order.");
  }
  const candidates = Array.isArray(body.signers) ? signerKeys(body.signers).map(String) : [];
  const transactions = (raw as string[]).map((base64) => {
    const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
    if (!tx.message.staticAccountKeys[0]?.equals(owner)) throw new RuntimeInputError("Every transaction must be paid by the connected wallet.");
    return tx;
  });
  const connection = createSolanaConnection();
  const { signatures, failure } = await sendInOrder(connection, transactions);
  const recorded = runtimeStore.readManaged(owner.toBase58())[pool.address] ?? [];
  // Only a sequence that reached the chain may change what Ranger manages.
  if (!signatures.length) return { signatures, failure, positions: recorded };
  const { data } = await fetchDlmmOwnerPositions(pool.address, owner, connection);
  const live = data.map(({ publicKey }) => publicKey.toBase58()).filter((key) => recorded.includes(key) || candidates.includes(key));
  await runtimeStore.setManaged(owner.toBase58(), pool.address, live);
  return { signatures, failure, positions: live };
}

/** Sends signed transactions one at a time, each confirmed before the next, and stops at the first failure. */
export async function sendInOrder(connection: ReturnType<typeof createSolanaConnection>, transactions: VersionedTransaction[]) {
  const signatures: string[] = [];
  let failure: string | null = null;
  // Each transaction can depend on the previous one: Meteora extends a wide position chunk by chunk.
  for (const [index, tx] of transactions.entries()) {
    const step = `Transaction ${index + 1} of ${transactions.length}`;
    const after = "Earlier transactions stand and nothing after it was sent.";
    let signature: string;
    try {
      signature = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
    } catch (error) {
      // Preflight states the reason, such as an expired blockhash or insufficient funds.
      const text = error instanceof Error ? error.message : "";
      const reason = (text.match(/Message: ([^\n]+?)\.?\s*(\n|$)/)?.[1] ?? text.split("\n")[0]).slice(0, 160) || "unknown error";
      failure = `Solana rejected ${step.toLowerCase()} (${reason}). ${after}`;
      break;
    }
    signatures.push(signature);
    try {
      await confirm(connection, signature);
    } catch {
      failure = `${step} did not confirm. ${after}`;
      break;
    }
  }
  return { signatures, failure };
}
