import { EQUITY_RULES, STRATEGY_RULES, type StrategyBlueprint } from "../lib/types";
import { getPoolByAddress, TRACKED_POOLS } from "../lib/pools";
import { POLICY_BOUNDS } from "../lib/policy-bounds";
import type { PolicyConfig, PoolDescriptor, PoolPolicyOverrides, RunMode, StrategyProfileId } from "../lib/types";

export const DEFAULT_MAX_EXIT_COST_BPS = 100;
export const STRATEGY_PROFILE_IDS = ["liquid_major", "anchored_rwa", "thin_route", "unproven"] as const satisfies readonly StrategyProfileId[];
export const NUMERIC_POOL_OVERRIDE_FIELDS = [
  "maxCapitalPerPoolUsd", "minRebalanceIntervalSec", "maxSwapCostBps", "volatilityLookbackHours", "rangeSigmaMultiplier",
  "minHalfWidthPct", "maxHalfWidthPct", "maxClosedSpreadPct", "minDailyVolumeUsd", "maxExitCostBps",
] as const;

export class PolicyOverrideError extends Error {}

function validateBlueprint(value: unknown, address?: string): StrategyBlueprint {
  const equity = value != null && Object.hasOwn(value, "equitySession");
  if (equity && address !== undefined && getPoolByAddress(address)?.assetClass !== "tokenized_stock") {
    throw new PolicyOverrideError("Equity session rules require a tracked tokenized stock");
  }
  const rules: [string, readonly string[]][] = Object.entries(equity ? EQUITY_RULES : STRATEGY_RULES);
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== rules.length ||
      !rules.every(([key, choices]) => Object.hasOwn(value, key) &&
        choices.some((choice) => choice === (value as Record<string, unknown>)[key]))) {
    throw new PolicyOverrideError("Invalid strategy blueprint");
  }
  const { entry, range, recenter, equitySession } = value as StrategyBlueprint;
  return equity ? { entry, range, recenter, equitySession } : { entry, range, recenter };
}

export function validatePoolOverrides(overrides: unknown, ownerPolicy: PolicyConfig, poolAddress?: string): PoolPolicyOverrides {
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new PolicyOverrideError("Pool overrides must be an object");
  }
  const valid: PoolPolicyOverrides = {};
  for (const [key, value] of Object.entries(overrides)) {
    const field = NUMERIC_POOL_OVERRIDE_FIELDS.find((name) => name === key);
    if (field) {
      const [min, max, integer] = POLICY_BOUNDS[field];
      if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max ||
          (integer && !Number.isInteger(value))) {
        throw new PolicyOverrideError(`${field} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
      }
      valid[field] = value;
    } else if (key === "blueprint") {
      valid.blueprint = validateBlueprint(value, poolAddress);
    } else if (key === "droughtExitMode" && (value === "sell_to_usdc" || value === "exit_cost_aware")) {
      valid.droughtExitMode = value;
    } else if (key === "enforceExitCapacity" && typeof value === "boolean") {
      valid.enforceExitCapacity = value;
    } else {
      throw new PolicyOverrideError(`Invalid pool override ${key}`);
    }
  }
  const effective = { ...ownerPolicy, ...valid };
  const ownerExitCap = ownerPolicy.maxExitCostBps ?? DEFAULT_MAX_EXIT_COST_BPS;
  const effectiveExitCap = effective.maxExitCostBps ?? ownerExitCap;
  if (effective.maxCapitalPerPoolUsd > ownerPolicy.maxCapitalPerPoolUsd ||
      effective.maxSwapCostBps > ownerPolicy.maxSwapCostBps ||
      effective.minRebalanceIntervalSec < ownerPolicy.minRebalanceIntervalSec ||
      effective.maxClosedSpreadPct > ownerPolicy.maxClosedSpreadPct ||
      effective.minDailyVolumeUsd < ownerPolicy.minDailyVolumeUsd ||
      effectiveExitCap > ownerExitCap ||
      (ownerPolicy.enforceExitCapacity === true && valid.enforceExitCapacity === false)) {
    throw new PolicyOverrideError("Pool overrides may only tighten owner safety limits");
  }
  if (effective.minHalfWidthPct > effective.maxHalfWidthPct) {
    throw new PolicyOverrideError("minHalfWidthPct must be no greater than maxHalfWidthPct");
  }
  return valid;
}

export function resolveEffectivePolicy(policy: PolicyConfig, poolAddress: string): PolicyConfig {
  const profile = Object.hasOwn(policy.strategyProfiles ?? {}, poolAddress) ? policy.strategyProfiles?.[poolAddress] : undefined;
  if (!profile) return policy;
  const { strategyProfiles: _profiles, ...owner } = policy;
  void _profiles;
  return { ...owner, ...validatePoolOverrides(profile.overrides, owner, poolAddress) };
}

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
  allowTokenizedStocksLive: true,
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
  "Tokenized-stock live execution is disabled in owner policy (allowTokenizedStocksLive=false).";

export function validateLiveEligibility(pool: PoolDescriptor, mode: RunMode, policy: PolicyConfig): Eligibility {
  if (!policy.allowedPoolAddresses.includes(pool.address)) {
    return { allowed: false, code: "pool_not_allowed", reason: `${pool.name} is not in the owner's allowed pool list.` };
  }
  if (mode === "live" && pool.assetClass === "tokenized_stock" && !policy.allowTokenizedStocksLive) {
    return { allowed: false, code: "tokenized_stock_live_locked", reason: TOKENIZED_STOCK_LOCK_REASON };
  }
  return { allowed: true, code: "ok", reason: `${pool.name} is eligible in ${mode} mode.` };
}
