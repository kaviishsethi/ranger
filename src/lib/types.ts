export type DexType = "meteora-dlmm" | "meteora-dlmm-pro";
export type AssetClass = "crypto" | "tokenized_stock";
export type PoolCategory = AssetClass | "dead" | "dlmm_pro";

export interface PoolToken {
  address: string;
  symbol: string;
  decimals: number;
}

export interface PoolDescriptor {
  address: string;
  name: string;
  dex: DexType;
  assetClass: AssetClass;
  category: PoolCategory;
  tokenX: PoolToken;
  tokenY: PoolToken;
  equityTicker?: string;
  rwaId?: string;
  pairInUsd?: boolean;
  note?: string;
}

// Market data timestamps are Unix seconds.
export interface PriceBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface OhlcvBar extends PriceBar {
  volumeUsd: number;
}

export interface TradeRecord {
  txHash: string;
  ts: number;
  kind: "buy" | "sell";
  volumeUsd: number;
  priceUsd: number;
  baseAmount: number;
  quoteAmount: number;
  fromAddress: string;
}

export interface LiquidityEvent {
  txHash: string;
  blockNumber: number;
  ts: number;
  kind: "add" | "remove";
  volumeUsd: number;
  baseAmount: number;
  quoteAmount: number;
  fromAddress: string;
}

export interface SourceProvenance {
  endpoint: string;
  fetchedAt: string;
}

export interface SourceResult<T> extends SourceProvenance {
  data: T;
}

export interface LiquidityEventsResult extends SourceProvenance {
  supported: boolean;
  status: number;
  events: LiquidityEvent[];
  note?: string;
}

export interface EquityRefBar extends PriceBar {
  session: "regular" | "pre" | "post";
}

export interface MarketSessionState {
  session: EquityRefBar["session"] | "closed_overnight" | "closed_weekend" | "closed_holiday";
  isOpen: boolean;
  minutesUntilClose: number | null;
  minutesSinceOpen: number | null;
  nextOpenIso: string;
  nextCloseIso: string;
  etLabel: string;
}

export type RunMode = "replay" | "live";

export interface BasePolicyConfig {
  allowedPoolAddresses: string[];
  maxCapitalPerPoolUsd: number;
  minRebalanceIntervalSec: number;
  maxSwapCostBps: number;
  volatilityLookbackHours: number;
  rangeSigmaMultiplier: number;
  minHalfWidthPct: number;
  maxHalfWidthPct: number;
  allowTokenizedStocksLive: boolean;
  preCloseParkMinutes: number;
  reopenSettleMinutes: number;
  maxClosedSpreadPct: number;
  maxSourceDisagreementPct: number;
  maxLiquidityOutflowPct: number;
  minDailyVolumeUsd: number;
}

export type DroughtExitMode = "sell_to_usdc" | "exit_cost_aware";
export type StrategyProfileId = "liquid_major" | "anchored_rwa" | "thin_route" | "unproven";

export const STRATEGY_RULES = {
  entry: ["immediate", "recovery"],
  range: ["centered", "trend", "reversion"],
  recenter: ["breakout", "confirmed", "anchor"],
} as const;

export const EQUITY_RULES = {
  ...STRATEGY_RULES,
  range: [...STRATEGY_RULES.range, "reference"],
  equitySession: ["regular_only", "confirmed_post"],
} as const;

export type StrategyBlueprint = {
  [K in keyof typeof STRATEGY_RULES]: typeof EQUITY_RULES[K][number]
} & { equitySession?: typeof EQUITY_RULES.equitySession[number] };

export interface PoolPolicyOverrides extends Partial<Pick<BasePolicyConfig,
  "maxCapitalPerPoolUsd" | "minRebalanceIntervalSec" | "maxSwapCostBps" | "volatilityLookbackHours" |
  "rangeSigmaMultiplier" | "minHalfWidthPct" | "maxHalfWidthPct" | "maxClosedSpreadPct" | "minDailyVolumeUsd"
>> {
  blueprint?: StrategyBlueprint;
  maxExitCostBps?: number;
  droughtExitMode?: DroughtExitMode;
  enforceExitCapacity?: boolean;
}

export interface ApprovedStrategyProfile {
  profileId: StrategyProfileId;
  proposalId: string;
  title: string;
  overrides: PoolPolicyOverrides;
  snapshotSha256: string;
  ownerPolicySha256: string;
  scorecardSha256: string;
  approvedAt: string;
}

export interface PolicyConfig extends BasePolicyConfig, Pick<PoolPolicyOverrides,
  "blueprint" | "maxExitCostBps" | "droughtExitMode" | "enforceExitCapacity"
> {
  strategyProfiles?: Record<string, ApprovedStrategyProfile>;
}

/**
 * A PUT /api/policy body. Every field is optional; `allowedPoolAddresses` replaces the whole list, while
 * `allowedPoolsAdd` / `allowedPoolsRemove` change single pools against the latest stored list, so two operators
 * toggling different pools never undo each other.
 */
export type PolicyPatch = Partial<Omit<PolicyConfig, "strategyProfiles" | "blueprint">> & {
  allowedPoolsAdd?: string[];
  allowedPoolsRemove?: string[];
  removeStrategyProfiles?: string[];
};

export interface PositionState {
  poolAddress: string;
  positionAddress?: string;
  lowerBinId: number;
  upperBinId: number;
  capitalUsd: number;
  lastRebalancedAt?: number;
}

export type AgentActionKind =
  | "open" | "hold" | "recenter" | "widen_pre_close" | "park_weekend" | "park_session"
  | "reenter_open" | "exit_danger" | "skip_policy" | "close";

export type AgentAction =
  | { kind: "hold" | "skip_policy" }
  | {
    kind: "open" | "recenter" | "widen_pre_close" | "reenter_open";
    lowerBinId: number;
    upperBinId: number;
    lowerPrice: number;
    upperPrice: number;
    capitalUsd: number;
  }
  | { kind: "park_weekend" | "park_session" | "exit_danger" | "close"; capitalUsd: number };

export interface EvidenceItem extends SourceProvenance {
  source: "coingecko" | "meteora" | "yahoo_finance" | "pyth" | "jupiter";
  label: string;
  // Timestamp (Unix seconds) of the data point the values describe.
  ts: number;
  values: Record<string, string | number | boolean | null>;
}

export interface AgentReceipt {
  id: string;
  poolAddress: string;
  ts: number;
  action: AgentAction;
  reason: string;
  evidence: EvidenceItem[];
  memo: string;
  equityUsd: number;
  txHash?: string;
}

/** One completed hourly bar in pair space (price of tokenX in tokenY), with USD context. */
export interface PairBar extends OhlcvBar {
  quoteUsd: number;
  usdClose: number;
  // True when CoinGecko returned no candle for the hour and the bar carries the previous close.
  synthetic: boolean;
}

export interface InsightNote {
  title: string;
  relatedCoinIds: string[];
  postedAt: string;
}

/** Everything the engine may see at one decision time. Replay and live build the same shape. */
export interface MarketFrame {
  pool: PoolDescriptor;
  mode: RunMode;
  // Decision time: the end of `bar`, Unix seconds.
  ts: number;
  bar: PairBar;
  // Trailing bars, oldest first, ending with `bar`.
  history: readonly PairBar[];
  poolTvlUsd: number;
  // TVL of the deepest tracked venue holding tokenX, a stand-in for aggregator routing depth (a Jupiter quote when live).
  routeDepthUsd?: number;
  fees: {
    swapFeeRate: number;
    lpFeeRate: number;
    // Cost of converting the quote token to or from USDC when it is not USD-pegged (0 for /USDC pools).
    quoteConversionRate: number;
    binStep: number;
    tickSpacing?: number;
    detail: string;
  };
  // Liquidity events in the trailing signal window, plus CoinGecko's support status for this DEX.
  liquidityEvents: { supported: boolean; status: number; events: readonly LiquidityEvent[] } & SourceProvenance;
  trades: readonly TradeRecord[];
  equity?: {
    ticker: string;
    lastRegularClose: EquityRefBar | null;
    latestExtended: EquityRefBar | null;
  } & SourceProvenance;
  insights: readonly InsightNote[];
  sources: {
    ohlcv: SourceProvenance;
    meteora: SourceProvenance;
    trades: SourceProvenance;
    ohlcvUsd?: SourceProvenance;
    insights?: SourceProvenance;
  };
}

export interface WeekendGapWindow {
  closeTs: number;
  openTs: number;
}

export interface WeekendGapReportRow extends WeekendGapWindow {
  poolAddress: string;
  poolName: string;
  maxWeekendSpreadPct: number | null;
  mondayGapPct: number | null;
  poolWindowMovePct: number;
  agentWindowPnlUsd: number;
  staticWindowPnlUsd: number;
  holdWindowPnlUsd: number;
  gapLossAvoidedUsd: number;
  feesForegoneUsd: number;
  agentDeployedAtStart: boolean;
  agentAction: string;
}

export interface ReplayPoolResult {
  pool: PoolDescriptor;
  fromTs: number;
  toTs: number;
  feesUsd: number;
  impermanentLossUsd: number;
  swapCostsUsd: number;
  agentPnlUsd: number;
  holdPnlUsd: number;
  staticRangePnlUsd: number;
  weekendGaps: WeekendGapReportRow[];
  receipts: AgentReceipt[];
}

export interface ReplaySummary {
  generatedAt: string;
  pools: ReplayPoolResult[];
}
