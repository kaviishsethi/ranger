import {
  DlmmProClient, MAX_TICK_ID, MIN_TICK_ID, derivePosition, getLiquidityFromAmounts,
  liquidityBitmap, tickUiPrice,
} from "@meteora-ag/dlmm-pro-sdk";
import { getAccount, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import type { PoolDescriptor } from "../lib/types";
import { createSolanaConnection, solanaRpcEndpoint, unsignedPayload } from "./rpc";

export async function fetchDlmmProOnchainState(poolAddress: string, connection = createSolanaConnection()) {
  const state = await new DlmmProClient(connection).state.fetchPool(new PublicKey(poolAddress));
  return {
    data: {
      activeTickId: state.tickCurrentId,
      tokenXMint: state.tokenXMint.toBase58(),
      tokenYMint: state.tokenYMint.toBase58(),
      tickSpacing: state.tickSpacing,
      sqrtPrice: state.sqrtPrice.toString(),
      liquidity: state.liquidity.toString(),
      feeConfig: state.feeConfig,
    },
    endpoint: solanaRpcEndpoint(connection),
    fetchedAt: new Date().toISOString(),
  };
}

export function alignDlmmProRange(lowerTickId: number, upperTickId: number, tickSpacing: number) {
  if (![lowerTickId, upperTickId, tickSpacing].every(Number.isSafeInteger) ||
      lowerTickId >= upperTickId || tickSpacing <= 0) {
    throw new Error("Invalid Meteora DLMM Pro tick range");
  }
  const tickLowerId = Math.floor(lowerTickId / tickSpacing) * tickSpacing;
  const tickUpperId = Math.ceil(upperTickId / tickSpacing) * tickSpacing;
  if (tickLowerId < MIN_TICK_ID || tickUpperId > MAX_TICK_ID) throw new Error("DLMM Pro tick range exceeds pool limits");
  return { tickLowerId, tickUpperId };
}

type ProProposal = { pool: PoolDescriptor; owner: PublicKey; nftMint: PublicKey } & (
  | { kind: "open"; lowerTickId: number; upperTickId: number; amountX: bigint; amountY: bigint }
  | { kind: "close" }
);

export async function buildUnsignedDlmmProProposal(input: ProProposal, connection = createSolanaConnection()) {
  const client = new DlmmProClient(connection);
  const { owner, nftMint } = input;
  const pool = new PublicKey(input.pool.address);
  const { pool: state, extensions } = await client.state.fetchPoolWithExtensions(pool);
  const { tickSpacing, tokenXMint, tokenYMint } = state;
  if (!tokenXMint.equals(new PublicKey(input.pool.tokenX.address)) ||
      !tokenYMint.equals(new PublicKey(input.pool.tokenY.address))) {
    throw new Error("DLMM Pro pool token mints differ from the tracked pair");
  }
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tokens = { pool, owner, signer: owner, nftMint, tokenXMint, tokenYMint };

  if (input.kind === "close") {
    const account = await getAccount(connection, getAssociatedTokenAddressSync(nftMint, owner, false, TOKEN_2022_PROGRAM_ID),
      "confirmed", TOKEN_2022_PROGRAM_ID);
    if (!account.owner.equals(owner) || account.amount !== 1n) throw new Error("The owner does not hold the DLMM Pro position NFT");
    const position = derivePosition(nftMint);
    const { positionArray, positions } = await client.state.fetchPositionArrayWithPositions(position, {
      withReward: extensions.rewards !== undefined,
    });
    if (!positionArray.pool.equals(pool) || !positionArray.nftMint.equals(nftMint)) {
      throw new Error("The DLMM Pro position does not belong to this pool");
    }
    const tickRanges = positions.map(({ tickLowerId, tickUpperId }) => ({ tickLowerId, tickUpperId }));
    if (positions.some((range) => !range.permanentLockedLiquidity.isZero() || !range.vestingLiquidity.isZero()) ||
        extensions.rewards?.length) {
      throw new Error("DLMM Pro positions with locked liquidity or rewards require owner-managed withdrawal");
    }
    const bitmap = liquidityBitmap(positions.flatMap((range, index) => range.unlockedLiquidity.isZero() ? [] : [index]));
    const { tx: close } = await client.position.closePosition({ ...tokens, tickRanges, rentReceiver: owner });
    close.recentBlockhash = blockhash;
    const transactions = [];
    if (!bitmap.isZero()) {
      const { tx: remove } = await client.position.removeLiquidityByBps({
        ...tokens,
        tickRanges: tickRanges.filter((_, index) => bitmap.testn(index)),
        parameters: {
          bps: 10_000, bitmap, expectedLayoutVersion: positionArray.layoutVersion,
          minAmountX: new BN(0), minAmountY: new BN(0),
        },
      });
      remove.recentBlockhash = blockhash;
      transactions.push(unsignedPayload(remove, "Withdraw DLMM Pro liquidity"));
    }
    const pendingFees = positions.some((range) => !range.feePendingX.isZero() || !range.feePendingY.isZero());
    if (!bitmap.isZero() || pendingFees) {
      const claimBitmap = liquidityBitmap(positions.map((_, index) => index));
      const { tx: claim } = await client.position.claimFee({ ...tokens, tickRanges, bitmap: claimBitmap });
      claim.recentBlockhash = blockhash;
      transactions.push(unsignedPayload(claim, "Claim DLMM Pro fees"));
    }
    transactions.push(unsignedPayload(close, "Close the DLMM Pro position NFT"));
    const [first, ...additionalTransactions] = transactions;
    return { ...first, additionalTransactions, positionAddress: position.toBase58(), tickRanges };
  }

  const range = alignDlmmProRange(input.lowerTickId, input.upperTickId, tickSpacing);
  const tickRanges = [range];
  const maxAmountX = new BN(input.amountX.toString());
  const maxAmountY = new BN(input.amountY.toString());
  const liquidity = getLiquidityFromAmounts({
    ...range, maxTokenX: maxAmountX, maxTokenY: maxAmountY,
    tickCurrentId: state.tickCurrentId, currentSqrtPrice: state.sqrtPrice,
  });
  if (liquidity.isZero()) throw new Error("The proposed token budgets provide no DLMM Pro liquidity");
  const { tx: open, position } = await client.position.openPosition({ ...tokens, payer: owner, tickRanges });
  const { tx: deposit } = await client.position.addLiquidity({
    ...tokens, tickRanges,
    parameters: { maxAmountX, maxAmountY, expectedLayoutVersion: null, bitmap: liquidityBitmap([0]), liquidities: [liquidity] },
  });
  open.recentBlockhash = blockhash;
  deposit.recentBlockhash = blockhash;
  return {
    ...unsignedPayload(open, "Open a DLMM Pro position"),
    additionalTransactions: [unsignedPayload(deposit, "Deposit DLMM Pro liquidity")],
    positionAddress: position.toBase58(),
    tickRanges,
    lowerPrice: tickUiPrice(range.tickLowerId, input.pool.tokenX.decimals, input.pool.tokenY.decimals).toNumber(),
    upperPrice: tickUiPrice(range.tickUpperId, input.pool.tokenX.decimals, input.pool.tokenY.decimals).toNumber(),
  };
}
