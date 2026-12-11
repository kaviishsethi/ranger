// Policy field limits: [min, max, integer?]. One table for the server's validation and the Policy drawer's inline checks.
export const POLICY_BOUNDS = {
  maxCapitalPerPoolUsd: [1, 1_000_000],
  minRebalanceIntervalSec: [0, 604_800, true],
  maxSwapCostBps: [0, 1_000],
  volatilityLookbackHours: [12, 168, true],
  rangeSigmaMultiplier: [0.1, 10],
  minHalfWidthPct: [0.1, 90],
  maxHalfWidthPct: [0.1, 90],
  preCloseParkMinutes: [0, 390, true],
  reopenSettleMinutes: [0, 390, true],
  maxClosedSpreadPct: [0, 100],
  maxSourceDisagreementPct: [0, 100],
  maxLiquidityOutflowPct: [0, 100],
  minDailyVolumeUsd: [0, 100_000_000],
  maxExitCostBps: [0, 1_000],
} as const;

export type BoundedPolicyField = keyof typeof POLICY_BOUNDS;
