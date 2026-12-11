import { createRequire } from "node:module";
import BN from "bn.js";
import { PublicKey, Transaction, type Keypair } from "@solana/web3.js";
import type Dlmm from "@meteora-ag/dlmm";
import { createSolanaConnection, solanaRpcEndpoint, unsignedPayload } from "./rpc";

const require = createRequire(import.meta.url);
// The SDK's ESM entry imports Anchor's CommonJS BN as a named export.
const dlmm = require("@meteora-ag/dlmm") as typeof import("@meteora-ag/dlmm") & typeof Dlmm;

async function loadPool(poolAddress: string, connection: Parameters<typeof Dlmm.create>[0]) {
  return dlmm.create(connection, new PublicKey(poolAddress));
}

export async function fetchDlmmOnchainState(poolAddress: string, connection = createSolanaConnection()) {
  const pool = await loadPool(poolAddress, connection);
  const activeBin = await pool.getActiveBin();
  const distribution = await pool.getBinsAroundActiveBin(10, 10).catch(() => null);
  return {
    data: {
      activeBinId: activeBin.binId,
      currentPrice: Number(activeBin.pricePerToken),
      binStep: pool.lbPair.binStep,
      bins: distribution?.bins.map((bin) => ({
        binId: bin.binId,
        price: bin.pricePerToken,
        xAmount: bin.xAmount.toString(),
        yAmount: bin.yAmount.toString(),
        liquidity: bin.supply.toString(),
      })) ?? null,
    },
    endpoint: solanaRpcEndpoint(connection),
    fetchedAt: new Date().toISOString(),
  };
}

export interface OnchainLpPosition {
  publicKey: PublicKey;
  lowerBinId: number;
  upperBinId: number;
  lowerPrice: number;
  upperPrice: number;
  totalXAmount: string;
  totalYAmount: string;
  withdrawableXAmount: bigint;
  withdrawableYAmount: bigint;
  lastUpdatedAt: number | null;
}

export async function fetchDlmmOwnerPositions(poolAddress: string, owner: PublicKey, connection = createSolanaConnection()) {
  const pool = await loadPool(poolAddress, connection);
  const { userPositions } = await pool.getPositionsByUserAndLbPair(owner);
  const price = (binId: number) => Number(pool.fromPricePerLamport(
    dlmm.getPriceOfBinByBinId(binId, pool.lbPair.binStep).toNumber(),
  ));
  const data: OnchainLpPosition[] = userPositions
    .filter(({ positionData }) => positionData.positionBinData.some(({ positionLiquidity }) => !new BN(positionLiquidity).isZero()))
    .map(({ publicKey, positionData }) => {
      const { lowerBinId, upperBinId, totalXAmount, totalYAmount, lastUpdatedAt } = positionData;
      return {
        publicKey, lowerBinId, upperBinId, lowerPrice: price(lowerBinId), upperPrice: price(upperBinId),
        totalXAmount, totalYAmount, lastUpdatedAt: lastUpdatedAt.toNumber() || null,
        withdrawableXAmount: BigInt(positionData.totalXAmountExcludeTransferFee.toString()),
        withdrawableYAmount: BigInt(positionData.totalYAmountExcludeTransferFee.toString()),
      };
    });
  return { data, endpoint: solanaRpcEndpoint(connection), fetchedAt: new Date().toISOString() };
}

export interface DlmmOpenInput {
  poolAddress: string;
  owner: PublicKey;
  positionSigners: PublicKey[];
  lowerBinId: number;
  upperBinId: number;
  amountX: bigint;
  amountY: bigint;
  slippageBps: number;
}

export async function buildUnsignedDlmmOpenTx(input: DlmmOpenInput, connection = createSolanaConnection()) {
  const { owner, positionSigners, lowerBinId, upperBinId } = input;
  const binCount = upperBinId - lowerBinId + 1;
  if (!Number.isSafeInteger(lowerBinId) || !Number.isSafeInteger(upperBinId) || binCount < 2) {
    throw new Error("Invalid Meteora bin range");
  }
  const positionsNeeded = Math.ceil(binCount / dlmm.MAX_BINS_PER_POSITION.toNumber());
  const signers = positionSigners.slice(0, positionsNeeded);
  if (new Set([owner.toBase58(), ...signers.map(String)]).size !== positionsNeeded + 1) {
    throw new Error(`This range needs ${positionsNeeded} distinct owner-controlled position signer public keys`);
  }
  const pool = await loadPool(input.poolAddress, connection);
  const strategy = { minBinId: lowerBinId, maxBinId: upperBinId, strategyType: dlmm.StrategyType.Spot };
  const totalXAmount = new BN(input.amountX.toString());
  const totalYAmount = new BN(input.amountY.toString());
  const slippage = input.slippageBps / 100;
  const summary = `Open DLMM liquidity across bins ${lowerBinId} to ${upperBinId}`;

  if (binCount <= dlmm.DEFAULT_BIN_PER_POSITION.toNumber()) {
    const tx = await pool.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: signers[0], totalXAmount, totalYAmount, strategy, user: owner, slippage,
    });
    return { ...unsignedPayload(tx, summary), additionalTransactions: [], positionAddresses: signers.map(String) };
  }

  const { instructionsByPositions } = await pool.initializeMultiplePositionAndAddLiquidityByStrategy(
    // The SDK only consumes publicKey. The owner retains every signing key.
    async (count) => {
      if (count !== signers.length) throw new Error(`The Meteora SDK requires ${count} position signers`);
      return signers.map((publicKey) => ({ publicKey }) as Keypair);
    },
    totalXAmount, totalYAmount, strategy, owner, owner, slippage,
  );
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const transactions = instructionsByPositions.flatMap((position) => {
    const batches = [[position.initializePositionIx, ...position.initializeAtaIxs], ...position.addLiquidityIxs];
    return batches.map((instructions) => unsignedPayload(
      new Transaction({ feePayer: owner, recentBlockhash: blockhash }).add(...instructions), summary,
    ));
  });
  const [first, ...additionalTransactions] = transactions;
  if (!first) throw new Error("Meteora returned no transactions for this range");
  return { ...first, additionalTransactions, positionAddresses: signers.map(String) };
}

export async function buildUnsignedDlmmCloseTx(
  input: { poolAddress: string; owner: PublicKey; position: PublicKey },
  connection = createSolanaConnection(),
) {
  const pool = await loadPool(input.poolAddress, connection);
  const { userPositions } = await pool.getPositionsByUserAndLbPair(input.owner);
  const position = userPositions.find(({ publicKey }) => publicKey.equals(input.position));
  if (!position) throw new Error("The DLMM position does not belong to the owner and pool");
  const { lowerBinId, upperBinId, positionBinData } = position.positionData;
  const hasLiquidity = positionBinData.some((bin) => !new BN(bin.positionLiquidity).isZero());
  const canCloseDirectly = !hasLiquidity && dlmm.isPositionNoFee(position.positionData) && dlmm.isPositionNoReward(position.positionData);
  const unsigned = canCloseDirectly
    ? [await pool.closePosition({ owner: input.owner, position })]
    : await pool.removeLiquidity({
      user: input.owner,
      position: input.position,
      fromBinId: lowerBinId,
      toBinId: upperBinId,
      bps: new BN(10_000),
      shouldClaimAndClose: true,
    });
  const [first, ...additionalTransactions] = unsigned.map((tx) => unsignedPayload(tx, "Withdraw and close DLMM liquidity"));
  if (!first) throw new Error("Meteora returned no transactions to close this position");
  return { ...first, additionalTransactions };
}
