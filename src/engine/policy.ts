import { TRACKED_POOLS } from "../lib/pools";
import type { PolicyConfig, PoolDescriptor, RunMode } from "../lib/types";

/** Owner policy. Every engine decision reads its limits from here. */
export const DEFAULT_POLICY: Readonly<PolicyConfig> = Object.freeze({
  allowedPoolAddresses: TRACKED_POOLS.map((pool) => pool.address),
  maxCapitalPerPoolUsd: 10_000,
  minRebalanceIntervalSec: 43_200,
  maxSwapCostBps: 50,
  volatilityLookbackHours: 48,
  rangeSigmaMultiplier: 2.0,
  minHalfWidthPct: 4.0,
  maxHalfWidthPct: 25,
  allowTokenizedStocksLive: false,
  preCloseParkMinutes: 60,
  reopenSettleMinutes: 30,
  maxClosedSpreadPct: 2.5,
  maxSourceDisagreementPct: 8.0,
  maxLiquidityOutflowPct: 15,
  minDailyVolumeUsd: 500,
});

export type EligibilityCode = "ok" | "pool_not_allowed" | "tokenized_stock_live_locked";

export interface Eligibility {
  allowed: boolean;
  code: EligibilityCode;
  reason: string;
}

export const TOKENIZED_STOCK_LOCK_REASON =
  "Live trading of tokenized stocks is locked: Backed Finance's xStocks terms exclude US persons, and the owner " +
  "has not confirmed an eligible jurisdiction (allowTokenizedStocksLive=false). Replay and simulation only.";

export function validateLiveEligibility(pool: PoolDescriptor, mode: RunMode, policy: PolicyConfig): Eligibility {
  if (!policy.allowedPoolAddresses.includes(pool.address)) {
    return { allowed: false, code: "pool_not_allowed", reason: `${pool.name} is not in the owner's allowed pool list.` };
  }
  if (mode === "live" && pool.assetClass === "tokenized_stock" && !policy.allowTokenizedStocksLive) {
    return { allowed: false, code: "tokenized_stock_live_locked", reason: TOKENIZED_STOCK_LOCK_REASON };
  }
  return { allowed: true, code: "ok", reason: `${pool.name} is eligible in ${mode} mode.` };
}
