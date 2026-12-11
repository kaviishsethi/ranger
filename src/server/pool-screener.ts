import path from "node:path";
import { DEFAULT_MAX_EXIT_COST_BPS, DEFAULT_POLICY, resolveEffectivePolicy } from "../engine/policy";
import { evaluateSignals } from "../engine/signals";
import { getPoolByAddress, SOL_USD_REF_POOL, TRACKED_POOLS } from "../lib/pools";
import type { MarketFrame, PoolDescriptor, PoolToken, PolicyConfig, SourceProvenance } from "../lib/types";
import { buildFrames, buildPairBars, buildSolUsdIndex, loadSnapshot, type PoolFrames, type Snapshot } from "../replay/runner";
import { classifyPoolRegime, poolRegimeWindow } from "../replay/verifier";
import { fetchLiquidityEvents, fetchPoolMeta, fetchPoolOhlcv, fetchTokenTopPools } from "./coingecko";
import { fetchYahooEquityBars, getLastRegularCloseAt, getLatestExtendedPrintAt } from "./equity-ref";
import { isObject } from "./http";
import { fetchFeeConfig } from "./live-market";

export const DEFAULT_SNAPSHOT_DIR = path.resolve("data/snapshots/v1");
const HOUR = 3600;
const PAGE_SIZE = 10;
const ENRICHMENT_LIMIT = 5;
const ENRICHMENT_CONCURRENCY = 3;
const DISCOVERY_TIMEOUT_MS = 6000;

export type PoolDiscoveryMode = "auto" | "live" | "snapshot";
type PoolSource = SourceProvenance & { source: "coingecko" | "meteora" | "yahoo_finance"; label: string };
type DiscoveryData = Awaited<ReturnType<typeof fetchTokenTopPools>>["data"];
type DiscoveryPool = DiscoveryData["pools"][number];

function citation(source: PoolSource["source"], label: string, { endpoint, fetchedAt }: SourceProvenance): PoolSource {
  return { source, label, endpoint, fetchedAt };
}

function dexId(pool: DiscoveryPool) {
  const dex = pool.relationships?.dex;
  return isObject(dex) && isObject(dex.data) && typeof dex.data.id === "string" ? dex.data.id : null;
}

function evaluateScreen(data: PoolFrames, policy: PolicyConfig, sources: PoolSource[], configVerified: boolean, asOfTs?: number) {
  const frames = poolRegimeWindow(data);
  const latest = frames.at(-1);
  const regime = classifyPoolRegime(data, policy);
  const { ageHours, exitCostBpsAtCapital, exitCapacityUsd, feeToLvrRatio, realCandleCoveragePct, medianRealSpreadPct,
    droughtDaysLast30, medianDailyVolumeUsd } = regime;
  const ageDays = Math.round(ageHours / 24 * 100) / 100;
  const tvlUsd = latest?.poolTvlUsd ?? null;
  const liquidityEventsSupported = latest?.liquidityEvents.supported ?? false;
  const flags: string[] = [];
  const exitLimit = policy.maxExitCostBps ?? DEFAULT_MAX_EXIT_COST_BPS;
  const lastPrint = frames.findLast(({ bar }) => !bar.synthetic);
  const stale = !lastPrint || (asOfTs ?? latest?.ts ?? 0) - lastPrint.ts >= 24 * HOUR;
  let outflow = false;
  if (liquidityEventsSupported) {
    outflow = frames.some((frame) => evaluateSignals(frame, policy).dangers.some(({ kind }) => kind === "liquidity_outflow"));
  }
  const earlierVolume = frames.slice(0, Math.max(0, frames.length - 168)).reduce((total, frame) => total + frame.bar.volumeUsd, 0);
  const recentVolume = frames.slice(-168).reduce((total, frame) => total + frame.bar.volumeUsd, 0);
  const regimeShift = frames.length >= 336 && earlierVolume > 0 &&
    recentVolume / 168 < earlierVolume / (frames.length - 168) * 0.35;

  const stalePrints = stale || realCandleCoveragePct < 75;
  const flag = (condition: boolean, code: string) => { if (condition) flags.push(code); };
  flag(tvlUsd !== null && tvlUsd < 2 * policy.maxCapitalPerPoolUsd, "thin_tvl");
  flag(droughtDaysLast30 >= 5, "drought_chronic");
  flag(feeToLvrRatio !== null && feeToLvrRatio < 1, "low_fee_lvr");
  flag(feeToLvrRatio === null, "fee_lvr_unmeasured");
  flag(frames.length < 720, "short_history");
  flag(stalePrints, "stale_prints");
  flag(exitCostBpsAtCapital !== null && exitCostBpsAtCapital > exitLimit, "exit_cost_high");
  flag(data.pool.category === "dead", "known_dead");
  flag(!configVerified, "config_unverified");
  flag(outflow, "liquidity_outflow");
  flag(regimeShift, "regime_shift");
  flag(medianRealSpreadPct !== null && medianRealSpreadPct > policy.maxClosedSpreadPct, "stock_spread_high");
  flag(data.pool.assetClass === "tokenized_stock" && medianRealSpreadPct === null, "stock_spread_unmeasured");

  const components = {
    feeCoverage: Math.min(30, 20 * (feeToLvrRatio ?? 0)),
    exitCapacity: 25 * Math.min(1, exitCapacityUsd / policy.maxCapitalPerPoolUsd),
    candleCoverage: 15 * realCandleCoveragePct / 100,
    history: 10 * Math.min(1, frames.length / 720, ageDays / 30),
    activity: Math.max(0, 10 - 2 * droughtDaysLast30) * Math.min(1, frames.length / 168),
    venue: configVerified ? 5 + (liquidityEventsSupported ? 5 : 0) : 0,
  };
  const score = Math.max(0, Math.round(Object.values(components).reduce((a, b) => a + b, 0) -
    (stale ? 15 : 0) - (outflow ? 15 : 0) - (regimeShift ? 10 : 0) -
    (flags.includes("stock_spread_high") ? 10 : 0) - (flags.includes("known_dead") ? 40 : 0)));
  const tier: "avoid" | "recommended" | "watchlist" = flags.includes("known_dead") || outflow || score < 45 ? "avoid"
    : score >= 75 && frames.length >= 720 && !stalePrints && configVerified && exitCapacityUsd >= policy.maxCapitalPerPoolUsd &&
      (feeToLvrRatio ?? 0) >= 1 && !flags.includes("regime_shift") && !flags.includes("stock_spread_high") &&
      !flags.includes("stock_spread_unmeasured") ? "recommended" : "watchlist";
  const recommendedCapitalUsd = tier === "avoid" || !configVerified || stalePrints || tvlUsd === null ? 0
    : Math.floor(Math.min(policy.maxCapitalPerPoolUsd, exitCapacityUsd, tvlUsd / 2) * (tier === "watchlist" ? 0.5 : 1));

  return {
    poolAddress: data.pool.address, poolName: data.pool.name, dex: data.pool.dex, assetClass: data.pool.assetClass,
    ...regime, ageDays, tvlUsd, lpFeeRate: latest?.fees.lpFeeRate ?? null, medianDailyVolumeUsd, liquidityEventsSupported, score,
    scoreComponents: Object.fromEntries(Object.entries(components).map(([key, value]) => [key, Math.round(value * 100) / 100])),
    tier, flags, recommendedCapitalUsd, sources,
  };
}

export interface PoolScreenResult {
  mode: "live" | "snapshot";
  asOf: string;
  snapshotSha256?: string;
  pools: ReturnType<typeof evaluateScreen>[];
  fallbackReason?: string;
}

export function screenSnapshot(snapshot: Snapshot, policy: PolicyConfig): PoolScreenResult {
  const solUsd = buildSolUsdIndex(snapshot.pools);
  const asOfTs = Date.parse(snapshot.manifest.generatedAt) / 1000;
  return {
    mode: "snapshot", asOf: snapshot.manifest.generatedAt, snapshotSha256: snapshot.manifestSha256,
    pools: snapshot.pools.map((snap) => {
      const effective = resolveEffectivePolicy(policy, snap.pool.address);
      const data = buildFrames(snapshot, snap, solUsd, effective);
      return evaluateScreen(data, effective, [
        citation("coingecko", "pool_metadata", snap.meta),
        citation("coingecko", "ohlcv_usd", snap.sources.ohlcvUsd),
        ...(snap.sources.ohlcvPair ? [citation("coingecko", "ohlcv_pair", snap.sources.ohlcvPair)] : []),
        citation("coingecko", "liquidity_events", snap.liquidityEvents),
        citation("meteora", "pool_configuration", snap.meteora),
        ...(data.frames[0]?.equity ? [citation("yahoo_finance", "equity_reference", data.frames[0].equity)] : []),
      ], true, asOfTs);
    }).sort((a, b) => b.score - a.score || a.poolAddress.localeCompare(b.poolAddress)),
  };
}

export function screenTrackedPoolsFromSnapshot(snapshotDir = DEFAULT_SNAPSHOT_DIR, policy: PolicyConfig = DEFAULT_POLICY) {
  return screenSnapshot(loadSnapshot(snapshotDir), policy);
}

function snapshotMintPage(mint: string, page: number, policy: PolicyConfig, fallbackReason?: string) {
  const snapshot = loadSnapshot(DEFAULT_SNAPSHOT_DIR);
  const matches = snapshot.pools.filter(({ pool }) => pool.tokenX.address === mint || pool.tokenY.address === mint)
    .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const addresses = new Set(matches.map(({ pool }) => pool.address));
  const { pools, ...screening } = screenSnapshot(snapshot, policy);
  const included = new Map<string, Record<string, unknown>>();
  for (const { meta } of matches) for (const item of meta.data.included) included.set(String(item.id), item);
  const endpoint = matches[0]?.meta.endpoint ?? "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens";
  return {
    mint, page, endpoint, fetchedAt: snapshot.manifest.generatedAt,
    pools: matches.map(({ meta }) => ({ ...meta.data, dexId: dexId(meta.data) })), included: [...included.values()],
    screening: { ...screening, pools: pools.filter(({ poolAddress }) => addresses.has(poolAddress)), ...(fallbackReason ? { fallbackReason } : {}) },
  };
}

function liveDescriptor(pool: DiscoveryPool, included: DiscoveryData["included"]): PoolDescriptor | undefined {
  const tracked = getPoolByAddress(pool.attributes.address);
  if (tracked) return tracked;
  const dex = dexId(pool);
  if (dex !== "meteora" && dex !== "meteora-dlmm" && dex !== "meteora-dlmm-pro") return;
  const token = (key: "base_token" | "quote_token"): PoolToken | undefined => {
    const relation = pool.relationships?.[key];
    if (!isObject(relation) || !isObject(relation.data) || typeof relation.data.id !== "string") return;
    const id = relation.data.id;
    const attributes = included.find((entry) => entry.id === id)?.attributes;
    if (!isObject(attributes) || typeof attributes.address !== "string" || typeof attributes.symbol !== "string" ||
        typeof attributes.decimals !== "number" || !Number.isInteger(attributes.decimals) || attributes.decimals < 0) return;
    return { address: attributes.address, symbol: attributes.symbol, decimals: attributes.decimals };
  };
  const tokenX = token("base_token");
  const tokenY = token("quote_token");
  if (!tokenX || !tokenY) return;
  const isPro = dex === "meteora-dlmm-pro";
  const equity = TRACKED_POOLS.find((trackedPool) => trackedPool.tokenX.address === tokenX.address && trackedPool.equityTicker);
  return {
    address: pool.attributes.address, name: pool.attributes.name, dex: isPro ? "meteora-dlmm-pro" : "meteora-dlmm",
    assetClass: equity?.assetClass ?? "crypto", category: isPro ? "dlmm_pro" : equity?.assetClass ?? "crypto",
    equityTicker: equity?.equityTicker, tokenX, tokenY,
    pairInUsd: tokenY.address === TRACKED_POOLS[0].tokenY.address,
  };
}

async function enrichLive(
  resource: DiscoveryPool, pool: PoolDescriptor, origin: SourceProvenance, policy: PolicyConfig, signal: AbortSignal,
) {
  const asOfTs = Math.floor(Date.parse(origin.fetchedAt) / 1000 / HOUR) * HOUR;
  const options = { limit: 720, beforeTimestamp: asOfTs - 1, includeEmptyIntervals: true, signal };
  const sources = [citation("coingecko", "token_pools", origin)];
  const data: PoolFrames = {
    pool, createdAt: String(resource.attributes.pool_created_at), bars: [], frames: [], equityBars: [],
  };
  try {
    const [config, usd, pair, events, equity] = await Promise.all([
      fetchFeeConfig(pool, signal), fetchPoolOhlcv(pool.address, "hour", options),
      pool.pairInUsd ? undefined : fetchPoolOhlcv(pool.address, "hour", { ...options, currency: "token", token: "base" }),
      fetchLiquidityEvents(pool.address, {}, signal).catch(() => null),
      pool.equityTicker ? fetchYahooEquityBars(pool.equityTicker, signal).catch(() => null) : null,
    ]);
    const tvl = config.tvlUsd ?? Number(resource.attributes.reserve_in_usd);
    if (!Number.isFinite(tvl) || tvl < 0) throw new Error("Missing pool TVL");
    const ohlcv = citation("coingecko", "ohlcv_usd", usd);
    const meteora = citation("meteora", "pool_configuration", config.source);
    sources.push(ohlcv, meteora);
    if (pair) sources.push(citation("coingecko", "ohlcv_pair", pair));
    if (events) sources.push(citation("coingecko", "liquidity_events", events));
    if (equity) sources.push(citation("yahoo_finance", "equity_reference", equity));
    data.equityBars = equity?.data.filter(({ ts }) => ts >= asOfTs - 32 * 24 * HOUR) ?? [];
    data.bars = buildPairBars({
      pool, ohlcvUsd: usd.data.filter((bar) => bar.ts < asOfTs && bar.ts >= asOfTs - 720 * HOUR && bar.volumeUsd > 0),
      ohlcvPair: pair?.data,
    }, new Map());
    data.frames = data.bars.map((bar, index): MarketFrame => ({
      pool, mode: "live", bar, ts: bar.ts + HOUR, history: data.bars.slice(Math.max(0, index - 96), index + 1),
      poolTvlUsd: tvl, fees: config.fees, trades: [], insights: [],
      liquidityEvents: events ?? { ...origin, supported: false, status: 0, events: [] },
      equity: equity && pool.equityTicker ? {
        ticker: pool.equityTicker, endpoint: equity.endpoint, fetchedAt: equity.fetchedAt,
        lastRegularClose: getLastRegularCloseAt(data.equityBars, bar.ts + HOUR),
        latestExtended: getLatestExtendedPrintAt(data.equityBars, bar.ts + HOUR),
      } : undefined,
      sources: { ohlcv, meteora, trades: origin },
    }));
    return evaluateScreen(data, policy, sources, true, asOfTs);
  } catch {
    return evaluateScreen(data, policy, sources, false, asOfTs);
  }
}

/** Reconfirm both mints and the venue before screening a direct lookup. */
export async function screenSolUsd(policy: PolicyConfig, parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  const pool = getPoolByAddress(SOL_USD_REF_POOL)!;
  const meta = await fetchPoolMeta(pool.address, signal);
  const matches = (side: string, mint: string) => {
    const link = meta.data.relationships?.[side];
    return isObject(link) && isObject(link.data) && link.data.id === "solana_" + mint;
  };
  if (meta.data.attributes.address !== pool.address || !["meteora", "meteora-dlmm"].includes(dexId(meta.data) ?? "") ||
      !matches("base_token", pool.tokenX.address) || !matches("quote_token", pool.tokenY.address)) return;
  const screen = await enrichLive(meta.data, pool, meta, resolveEffectivePolicy(policy, pool.address), signal);
  signal.throwIfAborted();
  return { screen, endpoint: meta.endpoint };
}

export async function screenPoolsByMint(
  { mint, page, mode }: { mint: string; page: number; mode: PoolDiscoveryMode },
  signal?: AbortSignal,
  policy: PolicyConfig = DEFAULT_POLICY,
) {
  signal?.throwIfAborted();
  if (mode === "snapshot" || mode === "auto" && !process.env.COINGECKO_API_KEY?.trim()) {
    return snapshotMintPage(mint, page, policy, mode === "auto" ? "coingecko_key_missing" : undefined);
  }
  const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
  const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const result = await fetchTokenTopPools(mint, page, budget);
    const { data, endpoint, fetchedAt } = result;
    const candidates = data.pools.flatMap((resource) => {
      const pool = liveDescriptor(resource, data.included);
      return pool ? [{ resource, pool }] : [];
    }).slice(0, ENRICHMENT_LIMIT);
    const screened: PoolScreenResult["pools"] = [];
    for (let i = 0; i < candidates.length; i += ENRICHMENT_CONCURRENCY) {
      if (budget.aborted) break;
      screened.push(...await Promise.all(candidates.slice(i, i + ENRICHMENT_CONCURRENCY).map(({ resource, pool }) =>
        enrichLive(resource, pool, result, resolveEffectivePolicy(policy, pool.address), budget),
      )));
    }
    signal?.throwIfAborted();
    if (mode === "auto" && (budget.aborted || screened.length && screened.every(({ flags }) => flags.includes("config_unverified")))) {
      const fallback = snapshotMintPage(mint, page, policy, "live_enrichment_unavailable");
      return {
        mint, page, endpoint, fetchedAt,
        pools: data.pools.map((pool) => ({ ...pool, dexId: dexId(pool) })), included: data.included,
        screening: fallback.screening,
      };
    }
    const screening: PoolScreenResult = { mode: "live", asOf: fetchedAt, pools: screened.sort((a, b) => b.score - a.score) };
    return {
      mint, page, endpoint, fetchedAt,
      pools: data.pools.map((pool) => ({ ...pool, dexId: dexId(pool) })), included: data.included, screening,
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (mode === "auto") return snapshotMintPage(mint, page, policy, "live_discovery_unavailable");
    throw error;
  }
}
