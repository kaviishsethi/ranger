import { PublicKey } from "@solana/web3.js";
import { createAgentState, evaluatePositionStep } from "../engine/agent";
import { validateLiveEligibility } from "../engine/policy";
import { getPoolByAddress, TRACKED_POOLS } from "../lib/pools";
import type { PoolDescriptor } from "../lib/types";
import { encodeReceiptMemo } from "../solana/memo";
import { getProposalOwner, isLiveTradingEnabled, isPrivySignerConfigured } from "../solana/privy";
import { buildUnsignedProposal } from "./agent-proposal";
import { isObject } from "./http";
import { createLiveMarketReader } from "./live-market";
import { LiveExecutionError, RuntimeInputError, runtimeStore, type ExecutionMode, type RuntimeReceipt, type RuntimeState } from "./runtime-store";

export interface RunAgentOptions {
  mode?: ExecutionMode;
  poolAddresses?: string[];
  simulateTransactions?: boolean;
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

function proposalConfig(envName: string) {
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

export async function runAgentCycle(options: RunAgentOptions = {}, store = runtimeStore) {
  const start = Date.now();
  const ts = Math.floor(start / 3_600_000) * 3600;
  const mode = options.mode ?? "simulate";
  if (!["simulate", "propose", "live"].includes(mode)) throw new RuntimeInputError("Invalid execution mode.");
  const pools = resolvePools(options.poolAddresses);
  const policy = store.readPolicy();
  validateExecutionMode(mode, pools, policy);
  const owner = mode !== "simulate" ? getProposalOwner() : undefined;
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

  for (let index = 0; index < pools.length; index += 3) {
    await Promise.all(pools.slice(index, index + 3).map(async (pool) => {
      try {
        const market = await readMarket(pool, mode === "live" ? "live" : "simulate");
        const { frame } = market;
        if (market.sourceIssues.length) sourceIssues.push({ poolAddress: pool.address, messages: market.sourceIssues });
        const capital = policy.maxCapitalPerPoolUsd;
        // Use the replay endowment in virtual inventory. Each half is valued at the latest completed bar.
        const cold = () => createAgentState(pool.address, 0, {
          x: capital / 2 / frame.bar.usdClose,
          y: capital / 2 / frame.bar.quoteUsd,
        });
        const old = previous.positions[pool.address];
        const realPositions = managed[pool.address] ?? [];
        const before = (mode === "simulate" || realPositions.length) && old ? old : cold();
        const alreadyEvaluated = mode === "simulate" && previous.markets[pool.address]?.ts === ts && !!old;
        if (alreadyEvaluated) {
          markets[pool.address] = { ...previous.markets[pool.address], currentPrice: market.currentPrice };
          return;
        }
        const step = evaluatePositionStep(before, frame, policy);
        if (mode === "simulate") {
          positions[pool.address] = step.nextState;
          markets[pool.address] = {
            ts, currentPrice: market.currentPrice, quoteUsd: frame.bar.quoteUsd, usdClose: frame.bar.usdClose,
            liquidityEventsSupported: frame.liquidityEvents.supported,
            stockSpreadPct: step.signals.metadata.spreadPct,
            lastRegularCloseUsd: frame.equity?.lastRegularClose?.close ?? null,
            evidence: [...market.evidence, ...step.signals.evidence],
          };
        }
        evaluated++;
        if (!step.receipt) return;
        const receipt: RuntimeReceipt = {
          ...step.receipt, evidence: [...step.receipt.evidence, ...market.evidence], mode,
        };
        receipt.memo = encodeReceiptMemo(receipt);
        if (mode !== "simulate") {
          receipt.proposal = await buildUnsignedProposal({
            frame, receipt, before, after: step.nextState, policy,
            context: {
              owner, positionSigners: signers[pool.address] ?? [], managedPositions: realPositions,
              simulate: options.simulateTransactions ?? false,
            },
          });
        }
        receipts.push(receipt);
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
    mode, execution: mode === "simulate" ? "virtual" : "unsigned",
    startedAt: new Date(start).toISOString(), finishedAt, durationMs: Date.now() - start,
    poolCount: pools.length, evaluated, receipts, errors, sourceIssues,
  };
}
