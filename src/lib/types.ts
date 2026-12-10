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

export interface PolicyConfig {
  allowedPoolAddresses: string[];
  maxCapitalPerPoolUsd: number;
  minRebalanceIntervalSec: number;
  maxSwapCostBps: number;
}

export interface PositionState {
  poolAddress: string;
  positionAddress?: string;
  lowerBinId: number;
  upperBinId: number;
  capitalUsd: number;
  lastRebalancedAt?: number;
}

export type AgentAction =
  | { kind: "hold" }
  | { kind: "open" | "recenter" | "widen"; lowerBinId: number; upperBinId: number; capitalUsd: number }
  | { kind: "exit" };

export interface EvidenceItem extends SourceProvenance {
  source: "coingecko" | "meteora" | "yahoo_finance" | "pyth";
  values: Record<string, string | number | boolean | null>;
}

export interface AgentReceipt {
  id: string;
  poolAddress: string;
  ts: number;
  action: AgentAction;
  reason: string;
  evidence: EvidenceItem[];
  txHash?: string;
}

export interface WeekendGapWindow {
  closeTs: number;
  openTs: number;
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
  weekendGaps: WeekendGapWindow[];
  receipts: AgentReceipt[];
}

export interface ReplaySummary {
  generatedAt: string;
  pools: ReplayPoolResult[];
}
