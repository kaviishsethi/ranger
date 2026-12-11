import { PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { SnapshotEquity, SnapshotPool } from "../../scripts/fetch-snapshot";
import type { Holding } from "../lib/portfolio";
import { solUsd } from "../lib/pools";
import type { PoolToken, PriceBar, SourceProvenance, SourceResult } from "../lib/types";
import { buildPairBars, loadSnapshot, type Snapshot } from "../replay/runner";
import { fetchDlmmProOnchainState } from "../solana/meteora-dlmm-pro";
import { createSolanaConnection } from "../solana/rpc";
import { fetchLiquidityEvents, fetchPoolMeta, fetchPoolOhlcv, fetchPoolTrades, fetchRwaDetail } from "./coingecko";
import { fetchYahooEquityBars } from "./equity-ref";
import { isObject, readObject, readString } from "./http";
import { DEFAULT_SNAPSHOT_DIR } from "./pool-screener";
import { fetchMeteoraPool } from "./meteora-api";

const HOUR = 3600;
const MONTH = 30 * 24 * HOUR;
const MAX_INPUT = 4_000_000;
type Metadata = SnapshotPool["meta"];
type Reference = { ticker: string; tokenId: string; rwaId: string; endpoint: string; equity: SnapshotEquity };
type History = { pool: SnapshotPool; reference?: Reference; pages: SourceProvenance[] };
export type Archive = { sha256: string; gzip: string } | { sha256: string; source: "v1" };
export class HistoryError extends Error {}

function provenance({ endpoint, fetchedAt }: SourceProvenance) {
  return { endpoint, fetchedAt };
}

function relation(meta: Metadata, key: string) {
  const link = readObject(meta.data.relationships?.[key], key);
  return readString(readObject(link.data, key).id, key);
}

function token(meta: Metadata, side: string): PoolToken {
  const id = relation(meta, side);
  const attrs = readObject(meta.data.included.find(item => item.id === id)?.attributes, side);
  const address = readString(attrs.address, "mint");
  const decimals = attrs.decimals;
  if (id !== "solana_" + address || new PublicKey(address).toBase58() !== address ||
      typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > 15) {
    throw new HistoryError("CoinGecko token identity failed verification.");
  }
  // Only canonical quote mints may receive SOL or stablecoin pricing assumptions.
  for (const known of [solUsd.tokenX, solUsd.tokenY]) {
    if (address !== known.address) continue;
    if (decimals !== known.decimals) throw new HistoryError("Quote mint precision mismatch.");
    return known;
  }
  const symbol = readString(attrs.symbol, "token symbol").slice(0, 32);
  return { address, decimals, symbol: ["SOL", "USDC"].includes(symbol) ? "Other" : symbol };
}

async function config(address: string, x: PoolToken, y: PoolToken, pro: boolean, signal: AbortSignal): Promise<SnapshotPool["meteora"]> {
  const matches = (a: string, b: string) => (a === x.address && b === y.address) || (a === y.address && b === x.address);
  if (pro) {
    const state = await fetchDlmmProOnchainState(address, createSolanaConnection(signal));
    const { tokenXMint, tokenYMint, tickSpacing, feeConfig } = state.data;
    if (!matches(tokenXMint, tokenYMint) || !(tickSpacing > 0)) throw new HistoryError("DLMM Pro pool identity mismatch.");
    return { ...provenance(state), data: { address, tickSpacing, feeConfig } };
  }
  const result = await fetchMeteoraPool(address, signal);
  const { tokenX, tokenY, tvlUsd, binStep, baseFeePct, protocolFeePct } = result.data;
  if (result.data.address !== address || !matches(tokenX.address, tokenY.address) ||
      [tokenX, tokenY].some(t => t.decimals !== (t.address === x.address ? x : y).decimals) ||
      !(tvlUsd > 0 && binStep > 0 && baseFeePct >= 0 && baseFeePct < 100 && protocolFeePct >= 0 && protocolFeePct <= 100)) {
    throw new HistoryError("Meteora could not confirm the pool, fee settings or liquidity.");
  }
  return result;
}

// A slug is only a lookup hint. Verify the issuer token's ID and Solana mint
// before using an equity clock. Unmatched products get pair-only research.
async function referenceFor(asset: Holding, start: number, end: number, signal: AbortSignal): Promise<Reference | undefined> {
  const slug = asset.id.replace(/-(xstocks?|ondo-tokenized-stock|backpack-securities|securitize-tokenized-stock)$/, "");
  if (slug === asset.id) return;
  try {
    const rwa = await fetchRwaDetail(slug, signal);
    const { tokens, id, asset_type, symbol } = rwa.data;
    const ticker = symbol.toUpperCase();
    if (id !== slug || !["stock", "etf"].includes(asset_type) || !/^[A-Z][A-Z0-9.-]{0,11}$/.test(ticker) ||
        !tokens?.some(t => t.id === asset.id && isObject(t.platforms) && t.platforms.solana === asset.mint)) return;
    const result = await fetchYahooEquityBars(ticker, signal);
    const data = result.data.filter(b => b.ts >= start - 7 * 24 * HOUR && b.ts < end && b.close > 0);
    if (!data.some(b => b.session === "regular")) return;
    return { ticker, tokenId: asset.id, rwaId: id, endpoint: rwa.endpoint,
      equity: { ...provenance(result), data, coverage: { oldestIso: new Date(data[0].ts * 1000).toISOString(),
        newestIso: new Date(data.at(-1)!.ts * 1000).toISOString() } } };
  } catch {
    signal.throwIfAborted();
    return;
  }
}

// Disjoint 30-day slices keep each page below the 1,000-candle ceiling.
// Empty intervals must remain synthetic in the replay and never count as observations.
async function history<T extends PriceBar>(start: number, end: number, load: (before: number) => Promise<SourceResult<T[]>>) {
  const pages: SourceProvenance[] = [];
  const candles = new Map<number, T>();
  for (let until = end; until > start; until -= MONTH) {
    const page = await load(until - 1);
    pages.push(provenance(page));
    for (const bar of page.data) {
      if (bar.ts < Math.max(start, until - MONTH) || bar.ts >= until) continue;
      if (bar.ts % HOUR || !(bar.low > 0 && bar.low <= Math.min(bar.open, bar.close) && bar.high >= Math.max(bar.open, bar.close))) {
        throw new HistoryError("Invalid hourly candle in the pool history.");
      }
      candles.set(bar.ts, bar);
    }
  }
  return { pages, data: [...candles.values()].sort((a, b) => a.ts - b.ts) };
}

export async function collectHistory(asset: Holding, address: string, parent?: AbortSignal): Promise<Archive> {
  const timeout = AbortSignal.timeout(45_000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  const end = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  if (new PublicKey(address).toBase58() !== address) throw new HistoryError("Invalid market address.");
  const meta = await fetchPoolMeta(address, signal);
  const dex = relation(meta, "dex");
  const pro = dex === "meteora-dlmm-pro";
  const created = Math.floor(Date.parse(String(meta.data.attributes.pool_created_at)) / 1000 / HOUR) * HOUR;
  if (meta.data.attributes.address !== address || (!pro && !["meteora", "meteora-dlmm"].includes(dex)) ||
      !Number.isFinite(created) || created >= end) throw new HistoryError("Pool identity or creation time is unconfirmed.");
  const base = token(meta, "base_token");
  const quote = token(meta, "quote_token");
  const side = base.address === asset.mint ? "base" : "quote";
  const [x, y] = side === "base" ? [base, quote] : [quote, base];
  if (x.address !== asset.mint || x.decimals !== asset.decimals || x.address === y.address) throw new HistoryError("Pool mint mismatch.");
  const meteora = await config(address, x, y, pro, signal);
  if (pro && !(Number(meta.data.attributes.reserve_in_usd) > 0 && Number.isFinite(Number(meta.data.attributes.reserve_in_usd)))) throw new HistoryError("Missing DLMM Pro liquidity.");
  const start = Math.max(created, end - 6 * MONTH);
  const options = (beforeTimestamp: number) => ({ token: side, beforeTimestamp, limit: 1000, includeEmptyIntervals: false, signal } as const);
  const pairInUsd = y.address === solUsd.tokenY.address;
  const [usd, pair, reference, trades, events] = await Promise.all([
    history(start, end, t => fetchPoolOhlcv(address, "hour", { ...options(t), currency: "usd" })),
    pairInUsd ? undefined : history(start, end, t => fetchPoolOhlcv(address, "hour", { ...options(t), currency: "token" })),
    referenceFor(asset, start, end, signal),
    fetchPoolTrades(address, signal),
    fetchLiquidityEvents(address, {}, signal),
  ]);
  signal.throwIfAborted();
  const pool: SnapshotPool = {
    pool: { address, tokenX: x, tokenY: y, name: x.symbol + " / " + y.symbol, pairInUsd,
      dex: pro ? "meteora-dlmm-pro" : "meteora-dlmm", assetClass: reference ? "tokenized_stock" : "crypto",
      category: pro ? "dlmm_pro" : reference ? "tokenized_stock" : "crypto",
      equityTicker: reference?.ticker, rwaId: reference?.rwaId },
    meta, meteora, candleRange: { fromTs: start, beforeTs: end - 1 },
    ohlcvUsd: usd.data.filter(b => b.volumeUsd > 0), ohlcvPair: pair?.data,
    sources: { ohlcvUsd: usd.pages[0], ohlcvPair: pair?.pages[0], trades: provenance(trades) },
    trades: trades.data.filter(t => t.ts >= start && t.ts < end), sampledTradeWindows: [],
    liquidityEvents: { ...events, events: events.events.filter(t => t.ts >= start && t.ts < end) },
  };
  const bars = buildPairBars(pool, new Map());
  if (bars.filter(b => !b.synthetic).length < 2) throw new HistoryError("Fewer than two matching traded hours. No replay possible.");
  const bytes = Buffer.from(JSON.stringify({ pool, reference, pages: [...usd.pages, ...pair?.pages ?? []] } satisfies History));
  if (bytes.length > MAX_INPUT) throw new HistoryError("History exceeds the bounded replay budget.");
  const gzip = gzipSync(bytes).toString("base64");
  if (gzip.length > 800_000) throw new HistoryError("Compressed history exceeds the plan budget.");
  return { sha256: createHash("sha256").update(bytes).digest("hex"), gzip };
}

// Bind to the immutable manifest instead of copying the committed candles.
export function savedCryptoHistory(mint: string, address: string): Snapshot {
  const saved = loadSnapshot(DEFAULT_SNAPSHOT_DIR, true);
  const pool = saved.pools.find(p => p.pool.address === address && p.pool.category === "crypto" && p.pool.tokenX.address === mint);
  if (!pool) throw new HistoryError("Missing saved crypto history for this pair.");
  return { ...saved, pools: [pool], researchOnly: true };
}

export function restoreHistory(archive: Archive, mint: string, address: string): Snapshot {
  if ("source" in archive) {
    const saved = savedCryptoHistory(mint, address);
    if (archive.source !== "v1" || saved.manifestSha256 !== archive.sha256) throw new HistoryError("Replay hash mismatch.");
    return saved;
  }
  const bytes = gunzipSync(Buffer.from(archive.gzip, "base64"), { maxOutputLength: MAX_INPUT });
  if (createHash("sha256").update(bytes).digest("hex") !== archive.sha256) throw new HistoryError("Replay hash mismatch.");
  const { pool, reference }: History = JSON.parse(bytes.toString("utf8"));
  if (pool.pool.tokenX.address !== mint || pool.pool.address !== address) throw new HistoryError("Replay identity mismatch.");
  const generatedAt = pool.meta.fetchedAt;
  return {
    researchOnly: true, dir: "", pools: [pool], manifestSha256: archive.sha256,
    manifest: { version: "v1", generatedAt, poolCount: 1, totalBytes: bytes.length, files: {} },
    stockIdentities: reference ? new Map([[mint, { ticker: reference.ticker, tokenId: reference.tokenId, endpoint: reference.endpoint }]]) : new Map(),
    equities: reference ? new Map([[reference.ticker, reference.equity]]) : new Map(),
    insights: { endpoint: "Not collected for this pool", fetchedAt: generatedAt, data: [] },
  };
}
