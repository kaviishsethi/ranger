import { PublicKey } from "@solana/web3.js";
import { createAgentState, evaluatePositionStep } from "../engine/agent";
import { openPosition, valueUsd } from "../engine/lp-math";
import { resolveEffectivePolicy, validateLiveEligibility } from "../engine/policy";
import { getPoolByAddress, TRACKED_POOLS } from "../lib/pools";
import type { EvidenceItem, MarketFrame, PoolDescriptor } from "../lib/types";
import { encodeReceiptMemo } from "../solana/memo";
import { fetchDlmmOwnerPositions, type OnchainLpPosition } from "../solana/meteora-dlmm";
import { fetchRegisteredDlmmProPositions } from "../solana/meteora-dlmm-pro";
import { getProposalOwner, isLiveTradingEnabled, isPrivySignerConfigured, signSolanaTxWithPrivy } from "../solana/privy";
import { buildUnsignedProposal } from "./agent-proposal";
import { isObject } from "./http";
import { createLiveMarketReader } from "./live-market";
import { LiveExecutionError, RuntimeInputError, runtimeStore, type ExecutionMode, type RuntimeReceipt, type RuntimeState } from "./runtime-store";
import { logError } from "./api";

export interface RunAgentOptions {
  mode?: ExecutionMode;
  poolAddresses?: string[];
  simulateTransactions?: boolean;
  /** Record a receipt only when a pool's action differs from its last receipt. */
  onlyChanges?: boolean;
}

export function validateExecutionMode(mode: ExecutionMode, pools: readonly PoolDescriptor[], policy: ReturnType<typeof runtimeStore.readPolicy>) {
  if (mode !== "live") return;
  for (const pool of pools) {
    const eligibility = validateLiveEligibility(pool, "live", policy);
    if (!eligibility.allowed) throw new LiveExecutionError(eligibility.reason);
  }
  if (!isLiveTradingEnabled()) throw new LiveExecutionError("Live trading requires LIVE_TRADING_ENABLED=true.");
  if (!isPrivySignerConfigured()) throw new LiveExecutionError("Live trading requires a configured Privy signer and policy.");
}

function resolvePools(addresses?: string[]) {
  if (!addresses) return TRACKED_POOLS;
  if (addresses.length === 0 || addresses.length > TRACKED_POOLS.length) {
    throw new RuntimeInputError("Select between 1 and 11 tracked pools.");
  }
  return [...new Set(addresses)].map((address) => {
    const pool = getPoolByAddress(address);
    if (!pool) throw new RuntimeInputError("The request includes an untracked pool address.");
    return pool;
  });
}

function publicKeys(value: unknown): PublicKey[] {
  if (!Array.isArray(value) || value.some((key) => typeof key !== "string")) {
    throw new RuntimeInputError("Proposal position configuration must contain arrays of public keys.");
  }
  try {
    return [...new Set<string>(value)].map((key) => new PublicKey(key));
  } catch {
    throw new RuntimeInputError("Proposal position configuration contains an invalid public key.");
  }
}

export function proposalConfig(envName: string) {
  const value = process.env[envName];
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (isObject(parsed)) return Object.fromEntries(Object.entries(parsed).map(([pool, keys]) => {
      if (!getPoolByAddress(pool)) throw new RuntimeInputError("Untracked proposal pool.");
      return [pool, publicKeys(keys)];
    }));
  } catch {
    throw new RuntimeInputError(`${envName} must map tracked pool addresses to arrays of public keys.`);
  }
  throw new RuntimeInputError(`${envName} must map tracked pool addresses to arrays of public keys.`);
}

export function markOnchainPosition(positions: OnchainLpPosition[], frame: MarketFrame, currentPrice: number) {
  const { pool, bar } = frame;
  const x = positions.reduce((total, position) => total + Number(position.totalXAmount), 0) / 10 ** pool.tokenX.decimals;
  const y = positions.reduce((total, position) => total + Number(position.totalYAmount), 0) / 10 ** pool.tokenY.decimals;
  const lower = positions.reduce((min, position) => position.lowerBinId < min.lowerBinId ? position : min);
  const upper = positions.reduce((max, position) => position.upperBinId > max.upperBinId ? position : max);
  const lowerPrice = lower.lowerPrice;
  const upperPrice = upper.upperPrice;
  // The engine models a continuous range. A single DLMM bin covers one bin step around its quoted price.
  const binFactor = lowerPrice === upperPrice ? Math.sqrt(1 + frame.fees.binStep / 10_000) : 1;
  const lastUpdatedAt = Math.max(0, ...positions.map((position) => position.lastUpdatedAt ?? 0)) || null;
  const deployedUsd = valueUsd({ x, y }, currentPrice, bar.quoteUsd);
  const position = {
    ...openPosition(deployedUsd, bar.close, lowerPrice / binFactor, upperPrice * binFactor, bar.quoteUsd),
    lowerBinId: lower.lowerBinId, upperBinId: upper.upperBinId,
    openedAt: lastUpdatedAt ?? frame.ts, widened: false,
  };
  return {
    state: { ...createAgentState(pool.address, 0), status: "active" as const, position, lastRebalanceAt: lastUpdatedAt },
    range: { lowerPrice, upperPrice },
    withdrawable: positions.reduce((total, position) => ({
      x: total.x + position.withdrawableXAmount, y: total.y + position.withdrawableYAmount,
    }), { x: 0n, y: 0n }),
  };
}

export async function runAgentCycle(options: RunAgentOptions = {}, store = runtimeStore) {
  const start = Date.now();
  const ts = Math.floor(start / 3_600_000) * 3600;
  const { mode = "propose" } = options;
  if (mode !== "propose" && mode !== "live") throw new RuntimeInputError("Invalid execution mode.");
  const pools = resolvePools(options.poolAddresses);
  const policy = store.readPolicy();
  const portfolio = store.readPortfolio();
  if (portfolio && mode === "live") throw new LiveExecutionError("Live signing is locked while an asset plan is active.");
  validateExecutionMode(mode, pools, policy);
  const owner = getProposalOwner();
  const signers = owner ? proposalConfig("SOLANA_POSITION_SIGNERS") : {};
  const managed = owner ? proposalConfig("SOLANA_MANAGED_POSITIONS") : {};
  const previous = store.readState();
  const positions: RuntimeState["positions"] = {};
  const markets: RuntimeState["markets"] = {};
  const receipts: RuntimeReceipt[] = [];
  const errors: { poolAddress: string; message: string }[] = [];
  const sourceIssues: { poolAddress: string; messages: string[] }[] = [];
  let evaluated = 0;
  const readMarket = createLiveMarketReader(ts, policy);
  const lastKind = new Map(options.onlyChanges
    ? [...store.readReceipts()].sort((a, b) => a.ts - b.ts).map((r) => [r.poolAddress, r.action.kind] as const)
    : []);

  for (let index = 0; index < pools.length; index += 3) {
    await Promise.all(pools.slice(index, index + 3).map(async (pool) => {
      try {
        const effective = resolveEffectivePolicy(policy, pool.address);
        const market = await readMarket(pool, "live");
        const { frame } = market;
        const issues = [...market.sourceIssues];
        const evidence = [...market.evidence];
        let realPositions = managed[pool.address] ?? [];
        let onchain: ReturnType<typeof markOnchainPosition> | undefined;
        let positionReadFailed = false;
        if (owner && (pool.dex === "meteora-dlmm" || realPositions.length)) {
          try {
            const { data, endpoint, fetchedAt } = pool.dex === "meteora-dlmm"
              ? await fetchDlmmOwnerPositions(pool.address, owner)
              : await fetchRegisteredDlmmProPositions(pool, owner, realPositions);
            if (data.length) onchain = markOnchainPosition(data, frame, market.currentPrice);
            realPositions = [...new Map(data.map(({ publicKey }) => [publicKey.toBase58(), publicKey])).values()];
            evidence.push(...data.map(({ publicKey, lowerBinId, upperBinId, totalXAmount, totalYAmount }): EvidenceItem => ({
              source: "meteora", label: "owner_position", endpoint, fetchedAt, ts,
              values: { position: publicKey.toBase58(), lowerBinId, upperBinId, totalXAmount, totalYAmount },
            })));
          } catch {
            positionReadFailed = true;
            issues.push(`Solana RPC could not read the owner's ${pool.dex === "meteora-dlmm" ? "DLMM" : "DLMM Pro"} positions.`);
          }
        }
        if (issues.length) sourceIssues.push({ poolAddress: pool.address, messages: issues });
        const capital = portfolio ? 0 : effective.maxCapitalPerPoolUsd;
        // Size a new proposal from the policy budget at the latest completed bar.
        const before = onchain?.state ?? createAgentState(pool.address, 0, {
          x: capital / 2 / frame.bar.usdClose,
          y: capital / 2 / frame.bar.quoteUsd,
        });
        const step = evaluatePositionStep(before, frame, effective);
        // A proposed change leaves the observed on-chain position intact until the owner executes it.
        positions[pool.address] = onchain ? {
          ...onchain.state, position: { ...onchain.state.position, ...onchain.range },
        } : step.nextState;
        markets[pool.address] = {
          ts, currentPrice: market.currentPrice, quoteUsd: frame.bar.quoteUsd, usdClose: frame.bar.usdClose,
          poolTvlUsd: frame.poolTvlUsd, liquidityEventsSupported: frame.liquidityEvents.supported,
          stockSpreadPct: step.signals.metadata.spreadPct, lastRegularCloseUsd: frame.equity?.lastRegularClose?.close ?? null,
          evidence: [...evidence, ...step.signals.evidence],
        };
        evaluated++;
        if (!step.receipt || portfolio || lastKind.get(pool.address) === step.receipt.action.kind) return;
        const receipt: RuntimeReceipt = {
          ...step.receipt, evidence: [...step.receipt.evidence, ...evidence], mode,
        };
        receipt.memo = encodeReceiptMemo(receipt);
        receipt.proposal = await buildUnsignedProposal({
          frame, receipt, before, after: step.nextState, policy: effective,
          context: {
            owner, positionSigners: signers[pool.address] ?? [], managedPositions: realPositions,
            withdrawable: onchain?.withdrawable, positionReadFailed, simulate: options.simulateTransactions ?? false,
          },
        });
        receipts.push(receipt);
        if (mode === "live" && receipt.proposal.status !== "incomplete") {
          const signed = [];
          for (const transaction of receipt.proposal.transactions) {
            if (store.readPortfolio()) throw new LiveExecutionError("An active asset plan blocks standalone signing.");
            const signedBase64Tx = await signSolanaTxWithPrivy(undefined, transaction.base64Tx, pool.address, policy)
              .catch(() => { throw new Error("Privy could not sign the proposed transaction sequence."); });
            signed.push({ ...transaction, signedBase64Tx });
          }
          receipt.proposal.transactions = signed;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Market data request failed";
        errors.push({ poolAddress: pool.address, message });
      }
    }));
  }

  const order = new Map(pools.map(({ address }, index) => [address, index]));
  const byPool = (a: { poolAddress: string }, b: { poolAddress: string }) => order.get(a.poolAddress)! - order.get(b.poolAddress)!;
  receipts.sort(byPool);
  errors.sort(byPool);
  sourceIssues.sort(byPool);
  const finishedAt = new Date().toISOString();
  if (evaluated > 0 || Object.keys(markets).length > 0 || previous.pendingReceipts.length > 0) {
    await store.commitCycle(previous, policy, { updatedAt: finishedAt, positions, markets, receipts });
  }
  return {
    mode, execution: mode === "live" ? "signed" : "unsigned",
    startedAt: new Date(start).toISOString(), finishedAt, durationMs: Date.now() - start,
    poolCount: pools.length, evaluated, receipts, errors, sourceIssues,
  };
}

/** Re-checks the tracked pools hourly, matching CoinGecko's hourly bars, so the hosted app stays current. */
export function startTrackedPoolLoop() {
  const flag = globalThis as typeof globalThis & { rangerPoolLoop?: boolean };
  if (flag.rangerPoolLoop || !process.env.COINGECKO_API_KEY?.trim()) return;
  flag.rangerPoolLoop = true;
  const tick = () => runAgentCycle({ onlyChanges: true }).then(
    ({ errors }) => errors.forEach((e) => logError(`pools ${e.poolAddress}`, e.message)),
    (error) => logError("pools", error),
  );
  setTimeout(() => void tick(), 60_000);
  setInterval(() => void tick(), 3_600_000);
}
