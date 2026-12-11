import { deployableShare, type Mandate } from "../lib/portfolio";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SnapshotEquity, SnapshotManifest, SnapshotPool } from "../../scripts/fetch-snapshot";
import { getUsMarketSession, isWeekendGapWindow } from "../lib/market-hours";
import { SOL_USD_REF_POOL, TRACKED_POOLS } from "../lib/pools";
import type {
  AgentReceipt, EquityRefBar, InsightNote, LiquidityEvent, MarketFrame, PairBar, PolicyConfig, PoolDescriptor,
  ReplayPoolResult, SourceProvenance, TradeRecord, WeekendGapReportRow,
} from "../lib/types";
import { getLastRegularCloseAt, getLatestExtendedPrintAt } from "../server/equity-ref";
import {
  type ManagedPosition, agentEquityUsd, createAgentState, evaluatePositionStep,
} from "../engine/agent";
import {
  BASELINE_HALF_WIDTH_PCT, HOURS_PER_YEAR, type ClPosition, type SwapVenue, type TokenAmounts, decodeDlmmProBaseFee, dlmmProLpFeeRate,
  estimateBarFeeUsd, impermanentLossUsd, lpFeeRateFromMeteora, openPosition, positionAmounts, positionValueUsd,
  repositionCost, swapDepthUsd, valueUsd,
} from "../engine/lp-math";
import { resolveEffectivePolicy } from "../engine/policy";
import { SIGNAL_WINDOW_HOURS, sig } from "../engine/signals";
import { snapRangeToBins } from "../engine/volatility";

const hour = 3600;
const day = 24 * hour;
const historyBars = 96;
const equityWindowBars = 80;
const equityCurvePoints = 120;
/** SOL → USDC through deep SOL/USDC pools (1–10 bp fee tiers plus impact). Other non-USD quotes pay 30 bp. */
const quoteConversionRates: Record<string, number> = { USDC: 0, SOL: 0.0005 };
const defaultQuoteConversionRate = 0.003;
const insightCoinIds: Record<string, string> = {
  SOL: "solana", USDC: "usd-coin", cbBTC: "coinbase-wrapped-btc", TRUMP: "official-trump", MELANIA: "melania-meme",
};

interface MeteoraClassic {
  binStep: number;
  baseFeePct: number;
  protocolFeePct: number;
  tvlUsd: number;
}

interface MeteoraPro {
  tickSpacing: number;
  feeConfig: { baseFee: { baseFeeMode: number; data: number[] } };
}

interface InsightsFile extends SourceProvenance {
  data: { title: string; related_coin_ids: string[]; posted_at: string }[];
}

export interface Snapshot {
  researchOnly?: true;
  dir: string;
  manifest: SnapshotManifest;
  manifestSha256: string;
  pools: SnapshotPool[];
  equities: Map<string, SnapshotEquity>;
  stockIdentities: Map<string, { ticker: string; tokenId: string; endpoint: string }>;
  insights: InsightsFile;
}

export function loadSnapshot(dir: string, verifyIntegrity = false): Snapshot {
  const manifestRaw = fs.readFileSync(path.join(dir, "manifest.json"));
  const manifest = JSON.parse(manifestRaw.toString("utf8")) as SnapshotManifest;
  const checked = new Set<string>();
  const readBytes = (file: string) => {
    const contents = fs.readFileSync(path.join(dir, file));
    if (verifyIntegrity) {
      const entry = manifest.files[file];
      if (!entry || contents.length !== entry.bytes || createHash("sha256").update(contents).digest("hex") !== entry.sha256) {
        throw new Error(`Snapshot integrity check failed for ${file}`);
      }
      checked.add(file);
    }
    return contents;
  };
  const read = <T>(file: string): T => JSON.parse(readBytes(file).toString("utf8")) as T;
  const pools = TRACKED_POOLS.map((pool) => read<SnapshotPool>(`pools/${pool.address}.json`));
  const equities = new Map<string, SnapshotEquity>();
  for (const pool of TRACKED_POOLS) {
    if (pool.equityTicker && !equities.has(pool.equityTicker)) {
      equities.set(pool.equityTicker, read<SnapshotEquity>(`equities/${pool.equityTicker}.json`));
    }
  }
  // Only static identity joins from the snapshot. RWA market totals at fetch
  // time must never become features in the historical training window.
  const stockIdentities: Snapshot["stockIdentities"] = new Map();
  for (const pool of TRACKED_POOLS) {
    if (!pool.rwaId || !pool.equityTicker || stockIdentities.has(pool.tokenX.address)) continue;
    const { data, endpoint } = read<{ endpoint: string; data: { id: string; symbol: string; asset_type: string;
      tokens: { id: string; platforms?: { solana?: string } }[] } }>(`rwas/${pool.rwaId}.json`);
    const token = data.tokens.find((item) => item.platforms?.solana === pool.tokenX.address);
    if (!token?.id || data.id !== pool.rwaId || data.asset_type !== "stock" || data.symbol.toUpperCase() !== pool.equityTicker) {
      throw new Error(`CoinGecko RWA identity mismatch for ${pool.name}`);
    }
    stockIdentities.set(pool.tokenX.address, { ticker: pool.equityTicker, tokenId: token.id, endpoint });
  }
  const insights = read<InsightsFile>("insights.json");
  if (verifyIntegrity) {
    for (const file of Object.keys(manifest.files)) {
      if (!/^rwas\/[a-z-]+\.json$/.test(file) && !checked.has(file)) throw new Error("Unexpected snapshot manifest file");
      if (!checked.has(file)) readBytes(file);
    }
  }
  return { dir, manifest, manifestSha256: createHash("sha256").update(manifestRaw).digest("hex"), pools, equities, stockIdentities, insights };
}

/** SOL/USD by hour: the SOL/USDC reference pool first, then the implied SOL price of every SOL-quoted pool. */
export function buildSolUsdIndex(pools: readonly SnapshotPool[]): Map<number, number> {
  const index = new Map<number, number>();
  for (const snap of pools) {
    if (snap.pool.tokenY.symbol !== "SOL" || !snap.ohlcvPair) continue;
    const pair = new Map(snap.ohlcvPair.map((bar) => [bar.ts, bar.close]));
    for (const bar of snap.ohlcvUsd) {
      const ratio = pair.get(bar.ts);
      if (ratio && ratio > 0 && !index.has(bar.ts)) index.set(bar.ts, bar.close / ratio);
    }
  }
  const ref = pools.find((snap) => snap.pool.address === SOL_USD_REF_POOL);
  for (const bar of ref?.ohlcvUsd ?? []) index.set(bar.ts, bar.close);
  return index;
}

/**
 * Hourly bars in pair space. /USDC pools use the USD candles with quoteUsd = 1. Other pools use the token-unit
 * candles and the pool's own implied quote price (USD close / pair close). Hours CoinGecko omits (no trades) carry
 * the last close with zero volume; for SOL-quoted pools the quote keeps moving with the SOL/USD index.
 */
export function buildPairBars(snap: Pick<SnapshotPool, "pool" | "ohlcvUsd" | "ohlcvPair">, solUsd: ReadonlyMap<number, number>): PairBar[] {
  const pair = new Map((snap.ohlcvPair ?? []).map((bar) => [bar.ts, bar]));
  const real = new Map<number, PairBar>();
  for (const bar of snap.ohlcvUsd) {
    if (snap.pool.pairInUsd) {
      real.set(bar.ts, { ...bar, quoteUsd: 1, usdClose: bar.close, synthetic: false });
      continue;
    }
    const p = pair.get(bar.ts);
    if (!p || !(p.close > 0) || !(bar.close > 0)) continue;
    real.set(bar.ts, {
      ts: bar.ts, open: p.open, high: p.high, low: p.low, close: p.close, volumeUsd: bar.volumeUsd,
      quoteUsd: bar.close / p.close, usdClose: bar.close, synthetic: false,
    });
  }
  const times = [...real.keys()].sort((a, b) => a - b);
  if (times.length === 0) return [];
  const bars: PairBar[] = [];
  for (let ts = times[0]; ts <= times[times.length - 1]; ts += hour) {
    const bar = real.get(ts);
    if (bar) {
      bars.push(bar);
      continue;
    }
    const prev = bars[bars.length - 1];
    const quoteUsd = snap.pool.tokenY.symbol === "SOL" ? solUsd.get(ts) ?? prev.quoteUsd : prev.quoteUsd;
    bars.push({
      ts, open: prev.close, high: prev.close, low: prev.close, close: prev.close, volumeUsd: 0,
      quoteUsd, usdClose: prev.close * quoteUsd, synthetic: true,
    });
  }
  return bars;
}

export function poolFees(snap: SnapshotPool): MarketFrame["fees"] {
  const quoteConversionRate = quoteConversionRates[snap.pool.tokenY.symbol] ?? defaultQuoteConversionRate;
  if (snap.pool.dex === "meteora-dlmm-pro") {
    const pro = snap.meteora.data as unknown as MeteoraPro;
    const fee = decodeDlmmProBaseFee(pro.feeConfig.baseFee);
    return {
      swapFeeRate: fee.steadyFeeRate, lpFeeRate: dlmmProLpFeeRate(fee.steadyFeeRate), quoteConversionRate,
      binStep: pro.tickSpacing,
      detail: `DLMM Pro feeConfig mode ${fee.mode}: steady ${Math.round(fee.steadyFeeNumerator)}/1e9, 10% protocol; dynamic fee excluded`,
    };
  }
  const classic = snap.meteora.data as unknown as MeteoraClassic;
  return {
    swapFeeRate: classic.baseFeePct / 100, lpFeeRate: lpFeeRateFromMeteora(classic.baseFeePct, classic.protocolFeePct),
    quoteConversionRate, binStep: classic.binStep,
    detail: `Meteora baseFeePct ${classic.baseFeePct}, protocolFeePct ${classic.protocolFeePct}; dynamic fee excluded`,
  };
}

function snapshotTvlUsd(snap: SnapshotPool): number {
  if (snap.pool.dex === "meteora-dlmm") return (snap.meteora.data as unknown as MeteoraClassic).tvlUsd;
  return Number(snap.meta.data.attributes.reserve_in_usd);
}

/** DLMM Pro TVL at time t, rebuilt backwards from today's TVL and the CoinGecko add/remove events after t. */
function tvlAt(snap: SnapshotPool, events: readonly LiquidityEvent[], tvlNow: number) {
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const suffix: number[] = new Array(sorted.length + 1).fill(0);
  for (let i = sorted.length - 1; i >= 0; i--) {
    suffix[i] = suffix[i + 1] + (sorted[i].kind === "add" ? sorted[i].volumeUsd : -sorted[i].volumeUsd);
  }
  return (ts: number) => {
    if (snap.pool.dex !== "meteora-dlmm-pro") return tvlNow;
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].ts <= ts) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(1, tvlNow - suffix[lo]);
  };
}

/** Deepest snapshot TVL among live tracked pools that hold this pool's tokenX: a stand-in for aggregator routing. */
export function routeDepthUsd(snapshot: Snapshot, pool: PoolDescriptor): number {
  let best = 0;
  for (const other of snapshot.pools) {
    if (other.pool.category === "dead") continue;
    const mints = [other.pool.tokenX.address, other.pool.tokenY.address];
    if (mints.includes(pool.tokenX.address)) best = Math.max(best, snapshotTvlUsd(other) || 0);
  }
  return best;
}

function mergedTrades(snap: SnapshotPool): TradeRecord[] {
  const byHash = new Map<string, TradeRecord>();
  for (const window of snap.sampledTradeWindows) for (const trade of window.trades) byHash.set(trade.txHash, trade);
  for (const trade of snap.trades) byHash.set(trade.txHash, trade);
  return [...byHash.values()].sort((a, b) => a.ts - b.ts || a.txHash.localeCompare(b.txHash));
}

function between<T extends { ts: number }>(sorted: readonly T[], from: number, to: number): T[] {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].ts <= from) lo = mid + 1;
    else hi = mid;
  }
  const out: T[] = [];
  for (let i = lo; i < sorted.length && sorted[i].ts <= to; i++) out.push(sorted[i]);
  return out;
}

/** Bars with ts < limit, newest last, at most `count` of them. */
function windowBefore<T extends { ts: number }>(sorted: readonly T[], limit: number, count: number): readonly T[] {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].ts < limit) lo = mid + 1;
    else hi = mid;
  }
  return sorted.slice(Math.max(0, lo - count), lo);
}

export interface PoolFrames {
  pool: PoolDescriptor;
  bars: PairBar[];
  frames: MarketFrame[];
  createdAt: string;
  equityBars: EquityRefBar[];
}

export function buildFrames(
  snapshot: Snapshot, snap: SnapshotPool, solUsd: ReadonlyMap<number, number>, policy?: PolicyConfig,
  options: { untilTs?: number } = {},
): PoolFrames {
  const { pool } = snap;
  const lookback = policy ? resolveEffectivePolicy(policy, pool.address).volatilityLookbackHours : historyBars - 1;
  const historyLength = Math.max(historyBars, lookback + 1);
  const bars = buildPairBars(snap, solUsd).filter(({ ts }) => options.untilTs === undefined || ts < options.untilTs);
  const fees = poolFees(snap);
  const tvlNow = snapshotTvlUsd(snap);
  // The snapshot TVL is a fixed replay input. Training must not reconstruct it from held-out liquidity events.
  const events = snap.liquidityEvents.events.filter(({ ts }) => options.untilTs === undefined || ts <= options.untilTs);
  const tvl = tvlAt(snap, events, tvlNow);
  const route = routeDepthUsd(snapshot, pool);
  events.sort((a, b) => a.ts - b.ts);
  const trades = mergedTrades(snap);
  const equity = pool.equityTicker ? snapshot.equities.get(pool.equityTicker) : undefined;
  const regular = equity?.data.filter((bar) => bar.session === "regular") ?? [];
  const extended = equity?.data.filter((bar) => bar.session !== "regular") ?? [];
  const coinIds = new Set([insightCoinIds[pool.tokenX.symbol], insightCoinIds[pool.tokenY.symbol], pool.rwaId].filter(Boolean));
  const insights: (InsightNote & { ts: number })[] = snapshot.insights.data
    .filter((note) => note.related_coin_ids.some((id) => coinIds.has(id)))
    .map((note) => ({
      title: note.title, relatedCoinIds: note.related_coin_ids, postedAt: note.posted_at,
      ts: Math.floor(Date.parse(note.posted_at) / 1000),
    }))
    .sort((a, b) => a.ts - b.ts);
  const liquiditySource = { endpoint: snap.liquidityEvents.endpoint, fetchedAt: snap.liquidityEvents.fetchedAt };
  const ohlcvSource = pool.pairInUsd ? snap.sources.ohlcvUsd : snap.sources.ohlcvPair ?? snap.sources.ohlcvUsd;

  const frames = bars.map((bar, i): MarketFrame => {
    const ts = bar.ts + hour;
    return {
      pool, mode: "replay", ts, bar,
      history: bars.slice(Math.max(0, i - historyLength + 1), i + 1),
      poolTvlUsd: tvl(ts),
      routeDepthUsd: route,
      fees,
      liquidityEvents: {
        supported: snap.liquidityEvents.supported, status: snap.liquidityEvents.status,
        events: between(events, ts - SIGNAL_WINDOW_HOURS * hour, ts), ...liquiditySource,
      },
      trades: between(trades, ts - SIGNAL_WINDOW_HOURS * hour, ts),
      equity: equity && pool.equityTicker ? {
        ticker: pool.equityTicker,
        lastRegularClose: getLastRegularCloseAt(windowBefore(regular, ts, equityWindowBars), ts),
        latestExtended: getLatestExtendedPrintAt(windowBefore(extended, ts, equityWindowBars), ts),
        endpoint: equity.endpoint, fetchedAt: equity.fetchedAt,
      } : undefined,
      insights: between(insights, ts - day, ts).map(({ title, relatedCoinIds, postedAt }) => ({ title, relatedCoinIds, postedAt })),
      sources: {
        ohlcv: { endpoint: ohlcvSource.endpoint, fetchedAt: ohlcvSource.fetchedAt },
        meteora: { endpoint: snap.meteora.endpoint, fetchedAt: snap.meteora.fetchedAt },
        trades: snap.sources.trades,
        insights: { endpoint: snapshot.insights.endpoint, fetchedAt: snapshot.insights.fetchedAt },
      },
    };
  });
  return { pool, bars, frames, createdAt: String(snap.meta.data.attributes.pool_created_at), equityBars: equity?.data ?? [] };
}

interface Series {
  ts: number[];
  agent: number[];
  hold: number[];
  staticRange: number[];
  agentFees: number[];
  staticFees: number[];
  spreadPct: (number | null)[];
  preActionEquity: number[];
  deployed: boolean[];
}

interface ReceiptContext {
  receipt: AgentReceipt;
  index: number;
  previousPosition: ManagedPosition | null;
  soldIdle: TokenAmounts | null;
}


function entryVenue(frame: MarketFrame): SwapVenue {
  return {
    swapFeeRate: frame.fees.swapFeeRate, quoteConversionRate: frame.fees.quoteConversionRate,
    depthUsd: swapDepthUsd(frame.poolTvlUsd, 0, frame.routeDepthUsd),
  };
}

/** Opens a range from a token endowment, paying only for the swap between the endowment and the range's mix. */
function startPosition(endowment: TokenAmounts, frame: MarketFrame, lowerPrice: number, upperPrice: number) {
  const { close: P, quoteUsd: q } = frame.bar;
  const capitalUsd = valueUsd(endowment, P, q);
  const draft = openPosition(capitalUsd, P, lowerPrice, upperPrice, q);
  const cost = repositionCost(endowment, positionAmounts(draft, P), P, q, entryVenue(frame)).costUsd;
  return { position: openPosition(capitalUsd - cost, P, lowerPrice, upperPrice, q), costUsd: cost };
}


const round2 = (value: number) => Math.round(value * 100) / 100;

export function replayPool(framesData: PoolFrames, policy: PolicyConfig, startingCapitalUsd?: number, mandate?: Mandate) {
  const { pool, frames, bars } = framesData;
  policy = resolveEffectivePolicy(policy, pool.address);

  const dead = pool.category === "dead";
  // Compare each strategy with holding the exact same starting inventory.
  const first = frames[0];
  const P0 = first.bar.close;
  const q0 = first.bar.quoteUsd;
  if (mandate && pool.tokenX.address !== mandate.mint) throw new Error("Mandate mint mismatch");
  const capital = mandate ? mandate.amount * P0 * q0 : startingCapitalUsd ?? policy.maxCapitalPerPoolUsd;
  const endowment: TokenAmounts = mandate ? { x: mandate.amount, y: 0 } : { x: capital / 2 / (P0 * q0), y: capital / 2 / q0 };
  const risk = mandate && { preserve: mandate.mandate === "preserve", stopUsd: capital * (1 - mandate.stopLossPct / 100) };
  const managedShare = Math.min(mandate ? deployableShare(mandate.mandate) : 1, policy.maxCapitalPerPoolUsd / capital);
  let state = createAgentState(pool.address, 0, { x: endowment.x * managedShare, y: endowment.y * managedShare });
  if (managedShare < 1) state.reserve = { x: endowment.x * (1 - managedShare), y: endowment.y * (1 - managedShare) };
  const receipts: AgentReceipt[] = [];
  const contexts: ReceiptContext[] = [];
  const series: Series = {
    ts: [], agent: [], hold: [], staticRange: [], agentFees: [], staticFees: [], spreadPct: [], preActionEquity: [],
    deployed: [],
  };

  const hold = endowment;
  const staticRange = snapRangeToBins(P0, BASELINE_HALF_WIDTH_PCT, first.fees.binStep, pool.tokenX.decimals, pool.tokenY.decimals);
  const { position: staticPosition, costUsd: staticCost } = startPosition(endowment, first, staticRange.lowerPrice, staticRange.upperPrice);
  let staticFees = 0;
  let staticFeeCapitalSum = 0;
  let staticInRangeBars = 0;
  let agentFeeCapitalSum = 0;

  frames.forEach((frame, i) => {
    const { close: P, quoteUsd: q, low, high, volumeUsd } = frame.bar;
    if (i > 0) {
      const value = positionValueUsd(staticPosition, P, q);
      const fee = estimateBarFeeUsd({
        low, high, volumeUsd, lowerPrice: staticPosition.lowerPrice, upperPrice: staticPosition.upperPrice,
        capitalUsd: value, lpFeeRate: frame.fees.lpFeeRate, poolTvlUsd: frame.poolTvlUsd, deadPool: dead,
      });
      staticFees += fee.feeUsd;
      staticFeeCapitalSum += value;
      if (P >= staticPosition.lowerPrice && P <= staticPosition.upperPrice) staticInRangeBars++;
    }
    const step = evaluatePositionStep(state, frame, policy, risk);
    agentFeeCapitalSum += step.marks.feeCapitalUsd;
    if (step.receipt) {
      receipts.push(step.receipt);
      const soldIdle = step.action.kind === "exit_danger" && !state.position && !step.nextState.idle ? state.idle : null;
      contexts.push({ receipt: step.receipt, index: i, previousPosition: step.previousPosition, soldIdle });
    }
    state = step.nextState;
    series.ts.push(frame.ts);
    series.agent.push(step.marks.equityUsd);
    series.preActionEquity.push(step.marks.preActionEquityUsd);
    series.hold.push(valueUsd(hold, P, q));
    series.staticRange.push(positionValueUsd(staticPosition, P, q) + staticFees);
    series.agentFees.push(state.ledger.feesUsd);
    series.staticFees.push(staticFees);
    series.spreadPct.push(step.signals.metadata.spreadPct);
    series.deployed.push(step.marks.deployed);
  });

  const last = frames[frames.length - 1];
  const { close: PN, quoteUsd: qN } = last.bar;
  const agentEquity = agentEquityUsd(state, PN, qN);
  const unrealizedIl = state.position ? impermanentLossUsd(state.position, PN, qN) : 0;
  const ledger = state.ledger;
  const ilUsd = ledger.realizedIlUsd + unrealizedIl;
  const agentPnl = agentEquity - capital;
  const holdPnl = valueUsd(hold, PN, qN) - capital;
  const staticPnl = positionValueUsd(staticPosition, PN, qN) + staticFees - capital;
  const actions = ledger.actions;
  const aprPct = (fees: number, capitalSum: number) => capitalSum > 0 ? 100 * fees / capitalSum * HOURS_PER_YEAR : 0;
  const realCandles = bars.filter((bar) => !bar.synthetic).length;

  const result = {
    pool,
    fromTs: bars[0].ts,
    toTs: bars[bars.length - 1].ts + hour,
    candles: realCandles,
    syntheticHours: bars.length - realCandles,
    poolCreatedAt: framesData.createdAt,
    poolTvlUsdAtSnapshot: round2(frames[frames.length - 1].poolTvlUsd),
    fees: { ...first.fees, swapFeeRate: sig(first.fees.swapFeeRate), lpFeeRate: sig(first.fees.lpFeeRate) },
    liquidityEventsSupported: first.liquidityEvents.supported,
    feesUsd: round2(ledger.feesUsd),
    feeAprPct: round2(aprPct(ledger.feesUsd, agentFeeCapitalSum)),
    impermanentLossUsd: round2(ilUsd),
    swapCostsUsd: round2(ledger.swapCostsUsd),
    marketPnlUsd: round2(agentPnl - ledger.feesUsd + ledger.swapCostsUsd - ilUsd),
    agentPnlUsd: round2(agentPnl),
    agentPnlPct: round2(100 * agentPnl / capital),
    holdPnlUsd: round2(holdPnl),
    holdPnlPct: round2(100 * holdPnl / capital),
    staticRangePnlUsd: round2(staticPnl),
    staticRangePnlPct: round2(100 * staticPnl / capital),
    staticRange: {
      halfWidthPct: BASELINE_HALF_WIDTH_PCT, lowerBinId: staticRange.lowerBinId, upperBinId: staticRange.upperBinId,
      feesUsd: round2(staticFees),
      feeAprPct: round2(aprPct(staticFees, staticFeeCapitalSum)),
      impermanentLossUsd: round2(impermanentLossUsd(staticPosition, PN, qN)), swapCostsUsd: round2(staticCost),
      timeInRangePct: round2(100 * staticInRangeBars / Math.max(1, frames.length - 1)),
    },
    rebalances: (actions.recenter ?? 0) + (actions.widen_pre_close ?? 0),
    recenters: actions.recenter ?? 0,
    widens: actions.widen_pre_close ?? 0,
    opens: actions.open ?? 0,
    dangerExits: actions.exit_danger ?? 0,
    weekendParks: actions.park_weekend ?? 0,
    reentries: actions.reenter_open ?? 0,
    policySkips: actions.skip_policy ?? 0,
    falseExits: 0,
    timeInRangePct: round2(100 * ledger.barsInRange / Math.max(1, ledger.barsTotal)),
    deployedPct: round2(100 * ledger.barsDeployed / Math.max(1, ledger.barsTotal)),
    finalStatus: state.status,
    audit: {} as Record<string, number>,
    weekendGaps: [] as WeekendGapReportRow[],
    receipts,
  };
  const typed: ReplayPoolResult = result;
  void typed;
  return { result, series, contexts, framesData, finalState: state };
}

export type PoolReplay = ReturnType<typeof replayPool>;

function indexOfTs(series: Series, ts: number): number {
  let lo = 0;
  let hi = series.ts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (series.ts[mid] <= ts) lo = mid;
    else hi = mid - 1;
  }
  return series.ts[lo] <= ts ? lo : -1;
}

export function weekendWindows(fromTs: number, toTs: number, policy: PolicyConfig): { closeTs: number; openTs: number }[] {
  const out: { closeTs: number; openTs: number }[] = [];
  let t = fromTs;
  while (t < toTs) {
    const closeTs = Date.parse(getUsMarketSession(t * 1000).nextCloseIso) / 1000;
    if (closeTs > toTs) break;
    if (isWeekendGapWindow(closeTs * 1000) && !isWeekendGapWindow(closeTs * 1000 - 1000)) {
      const openTs = Date.parse(getUsMarketSession(closeTs * 1000).nextOpenIso) / 1000 + policy.reopenSettleMinutes * 60;
      if (openTs <= toTs && closeTs - policy.preCloseParkMinutes * 60 - hour >= fromTs) out.push({ closeTs, openTs });
    }
    t = closeTs + hour;
  }
  return out;
}

export function weekendGapRows(replay: PoolReplay, policy: PolicyConfig): WeekendGapReportRow[] {
  const { series, framesData, result } = replay;
  const { pool, equityBars } = framesData;
  const regular = equityBars.filter((bar) => bar.session === "regular");
  const usdClose = framesData.bars.map((bar) => bar.usdClose);
  return weekendWindows(series.ts[0], series.ts[series.ts.length - 1], policy).map(({ closeTs, openTs }) => {
    const a = indexOfTs(series, closeTs - policy.preCloseParkMinutes * 60 - hour);
    const b = indexOfTs(series, openTs);
    let maxSpread: number | null = null;
    for (let k = a + 1; k <= b; k++) {
      const spread = series.spreadPct[k];
      if (spread !== null && series.ts[k] > closeTs && (maxSpread === null || Math.abs(spread) > Math.abs(maxSpread))) {
        maxSpread = spread;
      }
    }
    const friday = getLastRegularCloseAt(regular, closeTs + 1);
    const monday = regular.find((bar) => bar.ts >= openTs - policy.reopenSettleMinutes * 60);
    const agentPnl = series.agent[b] - series.agent[a];
    const staticPnl = series.staticRange[b] - series.staticRange[a];
    const agentFees = series.agentFees[b] - series.agentFees[a];
    const staticFees = series.staticFees[b] - series.staticFees[a];
    const actions = result.receipts.filter((r) => r.ts >= series.ts[a] && r.ts <= openTs).map((r) => r.action.kind);
    return {
      poolAddress: pool.address, poolName: pool.name, closeTs, openTs,
      maxWeekendSpreadPct: maxSpread === null ? null : sig(maxSpread, 4),
      mondayGapPct: friday && monday ? sig(100 * (monday.open / friday.close - 1), 4) : null,
      poolWindowMovePct: sig(100 * (usdClose[b] / usdClose[a] - 1), 4),
      agentWindowPnlUsd: round2(agentPnl),
      staticWindowPnlUsd: round2(staticPnl),
      holdWindowPnlUsd: round2(series.hold[b] - series.hold[a]),
      gapLossAvoidedUsd: round2((agentPnl - agentFees) - (staticPnl - staticFees)),
      feesForegoneUsd: round2(staticFees - agentFees),
      agentDeployedAtStart: series.deployed[a],
      agentAction: actions.length ? [...new Set(actions)].join("+") : series.deployed[a] ? "held_through" : "already_out",
    };
  });
}

export type AuditLabel = "helpful_exit" | "gap_avoided" | "false_exit" | "helpful_recenter" | "churn_loss";

export interface AuditEntry {
  poolName: string;
  receiptId: string;
  ts: number;
  action: string;
  label: AuditLabel;
  horizonHours: number;
  benefitUsd: number;
  actualDeltaUsd: number;
  counterfactualDeltaUsd: number;
  reason: string;
}

/**
 * Judges each exit, weekend park and recenter against the counterfactual of keeping the previous position
 * (fees included, no swap) until the horizon: 24 hours, or for weekend parks the Monday re-entry time.
 */
export function auditDecisions(replay: PoolReplay, policy: PolicyConfig, recenterHorizonHours = 24): AuditEntry[] {
  const { contexts, framesData, series } = replay;
  const { frames, pool } = framesData;
  const dead = pool.category === "dead";
  const out: AuditEntry[] = [];
  for (const { receipt, index, previousPosition } of contexts) {
    const kind = receipt.action.kind;
    if (!previousPosition || (kind !== "exit_danger" && kind !== "park_weekend" && kind !== "park_session" && kind !== "recenter")) continue;
    let horizonTs = receipt.ts + (kind === "recenter" ? recenterHorizonHours * hour : day);
    if (kind === "park_weekend") {
      const openTs = Date.parse(getUsMarketSession(receipt.ts * 1000).nextOpenIso) / 1000 + policy.reopenSettleMinutes * 60;
      horizonTs = Math.max(horizonTs, openTs);
    }
    const end = Math.min(frames.length - 1, indexOfTs(series, horizonTs));
    if (end <= index) continue;
    const position: ClPosition = previousPosition;
    const start = frames[index].bar;
    const cfStart = positionValueUsd(position, start.close, start.quoteUsd);
    let fees = 0;
    for (let k = index + 1; k <= end; k++) {
      const bar = frames[k].bar;
      fees += estimateBarFeeUsd({
        low: bar.low, high: bar.high, volumeUsd: bar.volumeUsd, lowerPrice: position.lowerPrice, upperPrice: position.upperPrice,
        capitalUsd: positionValueUsd(position, bar.close, bar.quoteUsd), lpFeeRate: frames[k].fees.lpFeeRate,
        poolTvlUsd: frames[k].poolTvlUsd, deadPool: dead,
      }).feeUsd;
    }
    const endBar = frames[end].bar;
    const counterfactual = positionValueUsd(position, endBar.close, endBar.quoteUsd) + fees - cfStart;
    const actual = series.agent[end] - series.preActionEquity[index];
    const benefit = actual - counterfactual;
    const label: AuditLabel = kind === "recenter"
      ? benefit >= 0 ? "helpful_recenter" : "churn_loss"
      : benefit >= 0 ? kind === "park_weekend" ? "gap_avoided" : "helpful_exit" : "false_exit";
    out.push({
      poolName: pool.name, receiptId: receipt.id, ts: receipt.ts, action: kind, label,
      horizonHours: Math.round((series.ts[end] - receipt.ts) / hour), benefitUsd: round2(benefit),
      actualDeltaUsd: round2(actual), counterfactualDeltaUsd: round2(counterfactual), reason: receipt.reason,
    });
  }
  return out;
}

function downsample(series: Series) {
  const n = series.ts.length;
  const step = Math.max(1, Math.ceil(n / equityCurvePoints));
  const points: { ts: number; agent: number; hold: number; staticRange: number }[] = [];
  for (let i = 0; i < n; i += step) {
    points.push({ ts: series.ts[i], agent: round2(series.agent[i]), hold: round2(series.hold[i]), staticRange: round2(series.staticRange[i]) });
  }
  if (points[points.length - 1].ts !== series.ts[n - 1]) {
    points.push({
      ts: series.ts[n - 1], agent: round2(series.agent[n - 1]), hold: round2(series.hold[n - 1]),
      staticRange: round2(series.staticRange[n - 1]),
    });
  }
  return points;
}

const isoDate = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);

function weekendAggregate(rows: readonly WeekendGapReportRow[]) {
  const sum = (pick: (row: WeekendGapReportRow) => number) => round2(rows.reduce((total, row) => total + pick(row), 0));
  const gaps = rows.flatMap((row) => row.mondayGapPct === null ? [] : [Math.abs(row.mondayGapPct)]);
  const spreads = rows.flatMap((row) => row.maxWeekendSpreadPct === null ? [] : [Math.abs(row.maxWeekendSpreadPct)]);
  return {
    windows: rows.length,
    agentWindowPnlUsd: sum((row) => row.agentWindowPnlUsd),
    staticWindowPnlUsd: sum((row) => row.staticWindowPnlUsd),
    holdWindowPnlUsd: sum((row) => row.holdWindowPnlUsd),
    gapLossAvoidedUsd: sum((row) => row.gapLossAvoidedUsd),
    feesForegoneUsd: sum((row) => row.feesForegoneUsd),
    netVsStaticUsd: sum((row) => row.agentWindowPnlUsd - row.staticWindowPnlUsd),
    agentBeatStaticWindows: rows.filter((row) => row.agentWindowPnlUsd > row.staticWindowPnlUsd).length,
    agentTrailedStaticWindows: rows.filter((row) => row.agentWindowPnlUsd < row.staticWindowPnlUsd).length,
    meanAbsMondayGapPct: gaps.length ? sig(gaps.reduce((a, b) => a + b, 0) / gaps.length, 4) : null,
    maxAbsWeekendSpreadPct: spreads.length ? sig(Math.max(...spreads), 4) : null,
  };
}

export const REPLAY_ASSUMPTIONS = [
  "Decisions run at the close of each CoinGecko hourly candle and use only data timestamped at or before that close.",
  "Hours with no CoinGecko candle (no trades) carry the previous close with zero volume; SOL-quoted pools keep marking SOL/USD from the SOL/USDC reference pool or other pools' implied SOL price.",
  "Pair prices: /USDC pools use USD candles with quoteUsd = 1; other pools use token-unit candles with quoteUsd = USD close ÷ pair close (unit audit in validation-report.json).",
  "Liquidity is modeled as a uniform concentrated range snapped to Meteora bins; fees = in-range share of the bar × USD volume × LP fee rate × capital/(effective TVL + capital) × concentration factor in [0.5, 2] versus a ±10% band, with the share capped at 1 so a bar never pays more than its real volume × LP fee rate. There is no APR ceiling.",
  "LP fee rate uses only the base fee (Meteora baseFeePct net of protocolFeePct, or the DLMM Pro feeConfig decoded with the SDK layout net of the 10% MM protocol fee); the dynamic fee is excluded.",
  "Pool TVL for classic DLMM pools is the Meteora API value at snapshot time applied to the whole history (no historical TVL exists in the snapshot); DLMM Pro TVL is rebuilt backwards from CoinGecko liquidity events. Live pools floor effective TVL at 2× capital; pools in the 'dead' category use their real TVL.",
  "Swap costs: the tokenX delta swaps at the pool's base fee plus slippage = 10% × trade ÷ depth (liquidity assumed within ±10% of price), capped at 10%, where depth = max(pool TVL, deepest live tracked pool holding tokenX) + 1h average volume; any tokenY shortfall or surplus converts to or from USDC (SOL 5 bp, other non-USD quotes 30 bp, USDC free).",
  "Every discretionary swap (open, re-entry, recenter, pre-close widen) must cost at most maxSwapCostBps of the inventory; danger exits are exempt. Weekend parks and price-dislocation exits withdraw to idle tokens (no swap); collapse-type exits sell to USDC. Recenters fire only once price is more than 0.5% outside the range and the rebalance cooldown has passed; stock pools widen before a weekday close only if the range is under 0.75× the closed-hours target, and narrow after the open only if it is over 2.2× the regular-hours target.",
  "Fees are claimed to USDC and not compounded; the agent redeploys at most maxCapitalPerPoolUsd; all three strategies start from the same $10,000 endowment at candle 0 (half tokenX, half tokenY at the candle-0 close), so hold pays no swap and the agent and static range pay only the swap from that 50/50 mix to their range's mix; all are marked to market at the last candle without exit costs. The agent holds the endowment as idle tokens until its first open.",
];

export function runReplay(snapshotDir: string, policy: PolicyConfig) {
  const snapshot = loadSnapshot(snapshotDir);
  const solUsd = buildSolUsdIndex(snapshot.pools);
  const replays = snapshot.pools.map((snap) => replayPool(buildFrames(snapshot, snap, solUsd, policy), policy));

  const weekendRows: WeekendGapReportRow[] = [];
  const audit: AuditEntry[] = [];
  for (const replay of replays) {
    const entries = auditDecisions(replay, policy);
    audit.push(...entries);
    replay.result.falseExits = entries.filter((entry) => entry.label === "false_exit").length;
    replay.result.audit = Object.fromEntries(
      (["helpful_exit", "gap_avoided", "false_exit", "helpful_recenter", "churn_loss"] as const)
        .map((label) => [label, entries.filter((entry) => entry.label === label).length]),
    );
    if (replay.framesData.pool.assetClass === "tokenized_stock") {
      const rows = weekendGapRows(replay, policy);
      replay.result.weekendGaps = rows;
      weekendRows.push(...rows);
    }
  }

  const stockReplays = replays.filter((replay) => replay.framesData.pool.assetClass === "tokenized_stock");
  const disclosurePools = stockReplays.map(({ framesData, result }) => ({
    name: framesData.pool.name,
    poolCreatedAt: framesData.createdAt.slice(0, 10),
    firstCandle: isoDate(result.fromTs),
    lastCandle: isoDate(result.toTs),
    weekendWindows: result.weekendGaps.length,
  }));
  const historyDisclosure = {
    summary: `Tokenized-stock history is short: ${weekendRows.length} weekend windows across ${stockReplays.length} pools. ` +
      "CoinGecko hourly candles reach back at most 365 days, so " +
      disclosurePools.map((p) => `${p.name} (launched ${p.poolCreatedAt}) has candles from ${p.firstCandle}`).join("; ") +
      ". Treat these numbers as a small sample, not a significance test.",
    pools: disclosurePools,
  };
  const receiptsWithInsight = replays.reduce((count, { result }) =>
    count + result.receipts.filter((r) => r.evidence.some((item) => item.label === "insight")).length, 0);
  const dataNotes = [
    `CoinGecko /insights in the snapshot holds ${snapshot.insights.data.length} notes, all posted on ` +
      `${[...new Set(snapshot.insights.data.map((note) => note.posted_at.slice(0, 10)))].join(", ")}; ` +
      `${receiptsWithInsight} receipts matched one to a pool token, so insight evidence is ${receiptsWithInsight ? "rare" : "absent"} in this replay.`,
    "CoinGecko /rwas prices are a single snapshot taken after the last candle, so replay spreads use Yahoo Finance bars only.",
    "Liquidity events exist only for the two DLMM Pro pools; every classic DLMM receipt records liquidityEventsSupported=false (HTTP 400) instead of inventing events.",
  ];
  const byBenefit = [...audit].sort((a, b) => a.benefitUsd - b.benefitUsd || a.ts - b.ts);
  const labels = ["helpful_exit", "gap_avoided", "false_exit", "helpful_recenter", "churn_loss"] as const;

  return {
    version: "v1",
    generatedAt: snapshot.manifest.generatedAt,
    note: "generatedAt is the snapshot time so reruns on the same snapshot are byte-identical.",
    snapshot: { version: snapshot.manifest.version, generatedAt: snapshot.manifest.generatedAt, manifestSha256: snapshot.manifestSha256 },
    engine: { entryPoint: "src/engine/agent.ts#evaluatePositionStep", mode: "replay" },
    policy,
    assumptions: REPLAY_ASSUMPTIONS,
    dataNotes,
    pools: replays.map(({ result, series }) => ({ ...result, equityCurve: downsample(series) })),
    weekendGapReport: {
      definition: "Each window runs from Friday (or pre-holiday) regular close − 60 min − 1 h to the next regular open + 30 min. " +
        "gapLossAvoidedUsd = (agent PnL − agent fees) − (static PnL − static fees); feesForegoneUsd = static fees − agent fees; " +
        "so agent − static = gapLossAvoided − feesForegone. aggregateWhileAgentDeployed keeps only windows where the agent " +
        "held a position going into the close; the full aggregate also counts pools it never entered.",
      aggregate: weekendAggregate(weekendRows),
      aggregateWhileAgentDeployed: weekendAggregate(weekendRows.filter((row) => row.agentDeployedAtStart)),
      perPool: Object.fromEntries(stockReplays.map(({ framesData, result }) => [framesData.pool.name, weekendAggregate(result.weekendGaps)])),
      historyDisclosure,
      windows: weekendRows,
    },
    mistakesAudit: {
      method: "Each exit_danger, park_weekend and recenter is compared with keeping the previous position (fees accrue, " +
        "no swap) for 24 h, or until Monday's open + 30 min for weekend parks. benefitUsd = actual equity change − " +
        "counterfactual change; negative means the action cost money.",
      counts: Object.fromEntries(labels.map((label) => [label, audit.filter((entry) => entry.label === label).length])),
      netBenefitUsd: Object.fromEntries(labels.map((label) => [
        label, round2(audit.filter((entry) => entry.label === label).reduce((sum, entry) => sum + entry.benefitUsd, 0)),
      ])),
      falseExits: byBenefit.filter((entry) => entry.label === "false_exit").slice(0, 40),
      worstMistakes: byBenefit.slice(0, 10),
      topWins: [...byBenefit].reverse().slice(0, 10),
    },
  };
}

export type ReplayResults = ReturnType<typeof runReplay>;
