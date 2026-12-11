import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DlmmProClient } from "@meteora-ag/dlmm-pro-sdk";
import { Connection, PublicKey } from "@solana/web3.js";
import { getUsMarketSession, isWeekendGapWindow } from "../src/lib/market-hours";
import { SOL_USD_REF_POOL, TRACKED_POOLS } from "../src/lib/pools";
import type {
  EquityRefBar, LiquidityEvent, LiquidityEventsResult, OhlcvBar, PoolDescriptor,
  PriceBar, SourceProvenance, SourceResult, TradeRecord,
} from "../src/lib/types";
import {
  fetchCoinInsights, fetchLiquidityEvents, fetchPoolMeta, fetchPoolOhlcvPaged,
  fetchPoolTrades, fetchRwaDetail, type TokenOhlcvBar,
} from "../src/server/coingecko";
import { fetchYahooEquityBars } from "../src/server/equity-ref";
import { isObject, readArray, readJson, readNumber, readObject, readString, request } from "../src/server/http";
import { fetchMeteoraPool } from "../src/server/meteora-api";

const snapshot = path.resolve("data/snapshots/v1");
const cap = 50 * 1024 * 1024;
const checkpointCap = 25 * 1024 * 1024;
const hour = 3600;
const day = 24 * hour;
const solanaRpc = "https://api.mainnet-beta.solana.com";
const coinGeckoPools = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools";
const pageLimit = 1000;
const maxCandlePages = 12;
const candlePageSpan = 31 * day;

interface FileRecord extends SourceProvenance {
  bytes: number;
  sha256: string;
  rowCount: number;
}

export interface SnapshotManifest {
  version: "v1";
  generatedAt: string;
  totalBytes: number;
  poolCount: number;
  files: Record<string, FileRecord>;
}

interface TradeWindow {
  fromTs: number;
  toTs: number;
  reason: string;
}

interface SampledTradeWindow extends TradeWindow, SourceProvenance {
  trades: TradeRecord[];
  truncated: boolean;
}

type PoolMeta = Awaited<ReturnType<typeof fetchPoolMeta>>;
type MeteoraConfig = Awaited<ReturnType<typeof fetchMeteoraPool>> | SourceResult<{
  address: string;
  tickSpacing: number;
  feeConfig: Awaited<ReturnType<DlmmProClient["state"]["fetchPool"]>>["feeConfig"];
  classicApiStatus?: 404;
}>;

export interface SnapshotPool {
  pool: PoolDescriptor;
  meta: PoolMeta;
  meteora: MeteoraConfig;
  candleRange: { fromTs: number; beforeTs: number };
  ohlcvUsd: OhlcvBar[];
  ohlcvPair?: TokenOhlcvBar[];
  sources: { ohlcvUsd: SourceProvenance; ohlcvPair?: SourceProvenance; trades: SourceProvenance };
  liquidityEvents: LiquidityEventsResult;
  trades: TradeRecord[];
  sampledTradeWindows: SampledTradeWindow[];
}

export interface SnapshotEquity extends SourceResult<EquityRefBar[]> {
  coverage: { oldestIso: string; newestIso: string } | null;
  note?: string;
}

function provenance({ endpoint, fetchedAt }: SourceProvenance): SourceProvenance {
  return { endpoint, fetchedAt };
}

function verifyCoinGeckoMeta(pool: PoolDescriptor, meta: PoolMeta): number {
  const { attributes, included, relationships } = meta.data;
  const idAt = (field: string) => {
    const relation = readObject(relationships?.[field], field);
    return readObject(relation.data, field).id;
  };
  const expectedDex = pool.dex === "meteora-dlmm" ? "meteora" : pool.dex;
  if (attributes.address !== pool.address || idAt("dex") !== expectedDex) {
    throw new Error(`CoinGecko pool identity mismatch for ${pool.name}`);
  }

  for (const [side, token] of [["base_token", pool.tokenX], ["quote_token", pool.tokenY]] as const) {
    const resource = included.find((entry) => entry.id === idAt(side));
    const actual = readObject(resource?.attributes, side);
    if (actual.address !== token.address || actual.symbol !== token.symbol || actual.decimals !== token.decimals) {
      throw new Error(`CoinGecko ${side} mismatch for ${pool.name}`);
    }
  }
  const createdAt = Date.parse(readString(attributes.pool_created_at, "pool creation time"));
  if (!Number.isFinite(createdAt)) throw new Error(`Invalid pool creation time for ${pool.name}`);
  return Math.floor(createdAt / 1000 / hour) * hour;
}

async function fetchMeteoraConfig(pool: PoolDescriptor): Promise<MeteoraConfig> {
  try {
    const result = await fetchMeteoraPool(pool.address);
    const { address, tokenX, tokenY } = result.data;
    if (address !== pool.address || tokenX.address !== pool.tokenX.address || tokenY.address !== pool.tokenY.address ||
        tokenX.decimals !== pool.tokenX.decimals || tokenY.decimals !== pool.tokenY.decimals) {
      throw new Error(`Meteora pool identity mismatch for ${pool.name}`);
    }
    return result;
  } catch (error) {
    if (pool.dex !== "meteora-dlmm-pro" || !(error instanceof Error) ||
        error.message !== "dlmm.datapi.meteora.ag returned HTTP 404") throw error;
  }

  const rpc = new Connection(solanaRpc, {
    disableRetryOnRateLimit: true,
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }),
  });
  try {
    const { tickSpacing, feeConfig, tokenXMint, tokenYMint } = await new DlmmProClient(rpc, "confirmed")
      .state.fetchPool(new PublicKey(pool.address));
    if (tokenXMint.toBase58() !== pool.tokenX.address || tokenYMint.toBase58() !== pool.tokenY.address) {
      throw new Error(`Solana RPC pool mints mismatch for ${pool.name}`);
    }
    return { data: { address: pool.address, tickSpacing, feeConfig, classicApiStatus: 404 },
      endpoint: solanaRpc, fetchedAt: new Date().toISOString() };
  } catch (error) {
    throw new Error(`DLMM Pro on-chain config failed for ${pool.name}: ${message(error)}`);
  }
}

async function readCoinGeckoPage(endpoint: string) {
  for (let attempt = 0; ; attempt++) {
    const response = await request(endpoint, {
      headers: { "x-cg-pro-api-key": process.env.COINGECKO_API_KEY!.trim() },
    });
    if (attempt < 3 && (response.status === 429 || response.status >= 500)) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      continue;
    }
    const body = readObject(await readJson(response, endpoint), "CoinGecko page");
    const next = isObject(body.meta) ? body.meta.next_cursor : undefined;
    return {
      rows: readArray(body.data, "CoinGecko rows").map((row) =>
        readObject(readObject(row, "CoinGecko row").attributes, "CoinGecko row attributes")),
      nextCursor: next == null ? undefined : readString(next, "CoinGecko next cursor"),
      status: response.status,
      fetchedAt: new Date().toISOString(),
    };
  }
}

function eventFields(row: Record<string, unknown>) {
  const ts = Date.parse(readString(row.block_timestamp, "event timestamp")) / 1000;
  if (!Number.isSafeInteger(ts) || ts < 0) throw new Error("Invalid CoinGecko event timestamp");
  return {
    ts,
    txHash: readString(row.tx_hash, "transaction hash"),
    fromAddress: readString(row.tx_from_address, "transaction sender"),
    volumeUsd: readNumber(row.volume_in_usd, "transaction USD volume"),
  };
}

async function fetchAllLiquidityEvents(pool: PoolDescriptor, remainingBytes: number): Promise<LiquidityEventsResult> {
  if (pool.dex === "meteora-dlmm") return fetchLiquidityEvents(pool.address);

  // The shared client exposes one page's events without its cursor.
  const endpoint = new URL(`${coinGeckoPools}/${pool.address}/liquidity_events`);
  endpoint.searchParams.set("per_page", "50");
  const firstEndpoint = endpoint.toString();
  const events: LiquidityEvent[] = [];
  const cursors = new Set<string>();
  let fetchedAt: string | undefined;
  let cursor: string | undefined;
  let eventBytes = 0;
  let status: number;
  do {
    if (cursor) endpoint.searchParams.set("cursor", cursor);
    const page = await readCoinGeckoPage(endpoint.toString());
    fetchedAt ??= page.fetchedAt;
    status = page.status;
    for (const row of page.rows) {
      const { kind } = row;
      if (kind !== "add" && kind !== "remove") throw new Error("Invalid liquidity event kind");
      const event = {
        ...eventFields(row), kind,
        blockNumber: readNumber(row.block_number, "liquidity event block"),
        baseAmount: readNumber(row.base_token_amount, "liquidity event base amount"),
        quoteAmount: readNumber(row.quote_token_amount, "liquidity event quote amount"),
      } satisfies LiquidityEvent;
      eventBytes += Buffer.byteLength(JSON.stringify(event)) + Number(events.length > 0);
      if (eventBytes >= remainingBytes) throw new Error(`Liquidity events exceed the snapshot budget for ${pool.name}`);
      events.push(event);
    }
    cursor = page.nextCursor;
    if (cursor) {
      if (cursors.has(cursor)) throw new Error(`Liquidity event cursor repeated for ${pool.name}`);
      cursors.add(cursor);
    }
  } while (cursor);

  return { supported: true, status, events: events.sort((a, b) => a.ts - b.ts), endpoint: firstEndpoint, fetchedAt };
}

async function fetchTradeSample(pool: PoolDescriptor, window: TradeWindow): Promise<SampledTradeWindow> {
  const endpoint = new URL(`${coinGeckoPools}/${pool.address}/trades/range`);
  endpoint.search = new URLSearchParams({
    from: String(window.fromTs), to: String(window.toTs), per_page: "100",
  }).toString();
  const { rows, fetchedAt, nextCursor } = await readCoinGeckoPage(endpoint.toString());
  const trades = rows.map((row): TradeRecord => {
    const { kind } = row;
    if (kind !== "buy" && kind !== "sell") throw new Error("Invalid sampled trade kind");
    const buy = kind === "buy";
    return {
      ...eventFields(row), kind,
      priceUsd: readNumber(buy ? row.price_to_in_usd : row.price_from_in_usd, "trade USD price"),
      baseAmount: readNumber(buy ? row.to_token_amount : row.from_token_amount, "trade base amount"),
      quoteAmount: readNumber(buy ? row.from_token_amount : row.to_token_amount, "trade quote amount"),
    };
  }).filter(({ ts }) => ts >= window.fromTs && ts <= window.toTs).sort((a, b) => a.ts - b.ts);
  return { ...window, trades, truncated: Boolean(nextCursor), endpoint: endpoint.toString(), fetchedAt };
}

function tradeWindows(bars: readonly OhlcvBar[], pool: PoolDescriptor, fromTs: number, beforeTs: number): TradeWindow[] {
  if (!bars.length || beforeTs - fromTs < day) return [];
  const newestEnd = bars[bars.length - 1].ts + hour;
  const lastStart = Math.min(beforeTs, newestEnd) - day;
  if (lastStart < fromTs) return [];
  const windows: TradeWindow[] = [];
  const select = (start: number, reason: string, allowOverlap = false) => {
    const from = Math.max(fromTs, Math.min(lastStart, start));
    const to = from + day - 1;
    const same = windows.find((window) => window.fromTs === from);
    if (same) {
      same.reason += `, ${reason}`;
      return true;
    }
    if (windows.length >= 6 || (!allowOverlap &&
        windows.some((window) => from <= window.toTs && to >= window.fromTs))) return false;
    windows.push({ fromTs: from, toTs: to, reason });
    return true;
  };

  if (pool.equityTicker) {
    for (let ts = Math.floor((newestEnd - 13 * hour) / hour) * hour; ts >= newestEnd - 8 * day; ts -= hour) {
      if (!isWeekendGapWindow(ts * 1000) || isWeekendGapWindow((ts + hour) * 1000)) continue;
      const open = Date.parse(getUsMarketSession(ts * 1000).nextOpenIso) / 1000;
      select(open - 12 * hour, "recent weekend reopening", true);
      for (let close = ts - hour; close >= ts - 5 * day; close -= hour) {
        if (isWeekendGapWindow(close * 1000)) continue;
        select(close + hour - 12 * hour, "recent weekend close", true);
        break;
      }
      break;
    }
  }

  const move = (bar: OhlcvBar) => bar.open > 0 && bar.close > 0 ? Math.abs(Math.log(bar.close / bar.open)) : 0;
  const largestMove = bars.reduce((best, bar) => move(bar) > move(best) ? bar : best);
  select(largestMove.ts - 12 * hour, "largest one-hour open-to-close move", true);

  const byHour = new Map(bars.map((bar) => [bar.ts, bar]));
  const scores = bars.map(({ ts }) => {
    let volume = 0;
    let high = 0;
    let low = Infinity;
    const start = ts - 23 * hour;
    for (let t = start; t <= ts; t += hour) {
      const bar = byHour.get(t);
      if (!bar) continue;
      volume += bar.volumeUsd;
      high = Math.max(high, bar.high);
      if (bar.low > 0) low = Math.min(low, bar.low);
    }
    return { start, volume, volatility: high > 0 && Number.isFinite(low) ? Math.log(high / low) : 0 };
  });
  for (const [metric, label, max] of [
    ["volume", "high 24-hour USD volume", 2], ["volatility", "high 24-hour price range", 2],
  ] as const) {
    let selected = 0;
    for (const candidate of scores.sort((a, b) => b[metric] - a[metric])) {
      if (windows.length >= 6 || selected >= max || candidate[metric] <= 0) break;
      if (candidate.start < fromTs || candidate.start > lastStart) continue;
      if (select(candidate.start, label)) selected++;
    }
  }
  return windows.sort((a, b) => a.fromTs - b.fromTs);
}

async function fetchHistory<T extends PriceBar>(
  fromTs: number, beforeTs: number, load: (from: number, before: number) => Promise<SourceResult<T[]>>,
): Promise<SourceResult<T[]>> {
  const pageCount = Math.ceil((beforeTs - fromTs + 1) / candlePageSpan);
  if (pageCount < 1 || pageCount > maxCandlePages) throw new Error("Invalid CoinGecko candle range");

  // Empty pages can precede older trades. Each time slice has at most 744 hourly candles.
  const pages = await Promise.all(Array.from({ length: pageCount }, async (_, index) => {
    const end = beforeTs - index * candlePageSpan;
    const start = Math.max(fromTs, end - candlePageSpan + 1);
    const page = await load(start, end);
    return { ...page, data: page.data.filter(({ ts }) => ts <= end) };
  }));
  return { ...provenance(pages[0]), data: pages.reverse().flatMap(({ data }) => data) };
}

async function fetchPool(pool: PoolDescriptor, now: number, remainingBytes: number): Promise<SnapshotPool> {
  const meta = await fetchPoolMeta(pool.address);
  const createdHour = verifyCoinGeckoMeta(pool, meta);
  const days = pool.category === "dlmm_pro" ? 30 : pool.category === "crypto" ? 180 : 365;
  const beforeTs = Math.floor(now / hour) * hour - 1;
  const fromTs = Math.max(createdHour, Math.ceil((now - days * day) / hour) * hour);
  const options = { aggregate: 1, limit: pageLimit, maxPages: maxCandlePages };
  const [meteora, usd, pair, liquidityEvents, trades] = await Promise.all([
    fetchMeteoraConfig(pool),
    fetchHistory(fromTs, beforeTs, (fromTimestamp, beforeTimestamp) =>
      fetchPoolOhlcvPaged(pool.address, "hour", { ...options, fromTimestamp, beforeTimestamp, currency: "usd" })),
    pool.pairInUsd ? undefined : fetchHistory(fromTs, beforeTs, (fromTimestamp, beforeTimestamp) =>
      fetchPoolOhlcvPaged(pool.address, "hour", { ...options, fromTimestamp, beforeTimestamp, currency: "token", token: "base" })),
    fetchAllLiquidityEvents(pool, remainingBytes),
    fetchPoolTrades(pool.address),
  ]);
  const windows = tradeWindows(usd.data, pool, Math.max(fromTs, Math.ceil((now - 365 * day) / hour) * hour), beforeTs + 1);
  const sampledTradeWindows = (await Promise.all(windows.map((window) => fetchTradeSample(pool, window))))
    .filter(({ trades }) => trades.length > 0);
  return {
    pool, meta, meteora, candleRange: { fromTs, beforeTs }, liquidityEvents, sampledTradeWindows,
    trades: trades.data, ohlcvUsd: usd.data, ohlcvPair: pair?.data,
    sources: { ohlcvUsd: provenance(usd), ohlcvPair: pair && provenance(pair), trades: provenance(trades) },
  };
}

function verifyUnitSamples(pool: SnapshotPool, solUsd: ReadonlyMap<number, number>) {
  const ratio = new Map(pool.ohlcvPair?.map(({ ts, close }) => [ts, close]));
  const samples = pool.ohlcvUsd.filter(({ ts, close }) =>
    close > 0 && (solUsd.get(ts) ?? 0) > 0 && (ratio.get(ts) ?? 0) > 0).slice(-5);
  if (samples.length !== 5) throw new Error(`Missing overlapping candle samples for ${pool.pool.name}`);
  const matches = samples.filter(({ ts, close }) => Math.abs(close / solUsd.get(ts)! / ratio.get(ts)! - 1) <= 0.025);
  if (matches.length < 4) throw new Error(`USD versus SOL price units failed for ${pool.pool.name}`);
  const { ts, close } = matches[matches.length - 1];
  console.log(`${pool.pool.name} unit sample ${new Date(ts * 1000).toISOString()}: ${close.toFixed(4)} USD ÷ ${solUsd.get(ts)!.toFixed(4)} USD/SOL ≈ ${ratio.get(ts)!.toFixed(6)} SOL`);
}

async function fetchEquity(ticker: string): Promise<SnapshotEquity> {
  try {
    const result = await fetchYahooEquityBars(ticker);
    if (!result.data.length) throw new Error("Yahoo Finance returned no equity bars");
    return { ...result, coverage: {
      oldestIso: new Date(result.data[0].ts * 1000).toISOString(),
      newestIso: new Date(result.data[result.data.length - 1].ts * 1000).toISOString(),
    } };
  } catch (error) {
    if (ticker !== "CRCL") throw error;
    return {
      data: [], coverage: null, note: message(error), fetchedAt: new Date().toISOString(),
      endpoint: "https://query1.finance.yahoo.com/v8/finance/chart/CRCL?interval=1h&range=1y&includePrePost=true",
    };
  }
}

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const key = process.env.COINGECKO_API_KEY?.trim();
  return key ? text.replaceAll(key, "[redacted]") : text;
}

async function main() {
  if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");
  if (!process.env.COINGECKO_API_KEY?.trim()) throw new Error("CoinGecko Pro credentials are required");
  fs.mkdirSync(snapshot, { recursive: true });
  const lockPath = path.join(snapshot, ".fetch.lock");
  const lock = fs.openSync(lockPath, "wx");
  const written: string[] = [];
  const directories = new Set<string>();
  const generatedAt = new Date().toISOString();
  const now = Math.floor(Date.parse(generatedAt) / 1000);
  const manifest: SnapshotManifest = {
    version: "v1", generatedAt, totalBytes: 0, poolCount: TRACKED_POOLS.length, files: {},
  };

  function write(relativePath: string, data: unknown, source: SourceProvenance, rowCount: number) {
    const content = Buffer.from(JSON.stringify(data) + "\n");
    if (manifest.totalBytes + content.length >= cap) throw new Error("Snapshot would exceed 50 MiB");
    const output = path.join(snapshot, relativePath);
    const directory = path.dirname(output);
    if (!fs.existsSync(directory)) {
      fs.mkdirSync(directory);
      directories.add(directory);
    }
    const fd = fs.openSync(output, "wx");
    written.push(output);
    try {
      fs.writeFileSync(fd, content);
    } finally {
      fs.closeSync(fd);
    }
    manifest.totalBytes += content.length;
    manifest.files[relativePath] = { bytes: content.length, sha256: createHash("sha256").update(content).digest("hex"),
      ...provenance(source), rowCount };
  }

  try {
    if (fs.readdirSync(snapshot).some((name) => name !== ".fetch.lock")) {
      throw new Error("Snapshot v1 already contains data and is immutable");
    }
    const solUsd = new Map<number, number>();
    for (const [index, pool] of TRACKED_POOLS.entries()) {
      const result = await fetchPool(pool, now, cap - manifest.totalBytes);
      if (pool.address === SOL_USD_REF_POOL) {
        for (const { ts, close } of result.ohlcvUsd) solUsd.set(ts, close);
      }
      if (pool.name === "cbBTC / SOL" || pool.name === "NVDAx / SOL") verifyUnitSamples(result, solUsd);
      const rowCount = result.ohlcvUsd.length + (result.ohlcvPair?.length ?? 0) + result.trades.length +
        result.liquidityEvents.events.length + result.sampledTradeWindows.reduce((count, w) => count + w.trades.length, 0);
      write(`pools/${pool.address}.json`, result, result.meta, rowCount);
      console.log(`[${index + 1}/${TRACKED_POOLS.length}] ${pool.name} · ${manifest.files[`pools/${pool.address}.json`].bytes.toLocaleString()} bytes`);
      if (index === 2) {
        if (manifest.totalBytes > checkpointCap) throw new Error(`First 3 pools wrote ${manifest.totalBytes} bytes, exceeding 25 MiB`);
        console.log(`First 3 pools wrote ${manifest.totalBytes.toLocaleString()} bytes`);
      }
    }

    const tickers = new Set(TRACKED_POOLS.flatMap((pool) => pool.equityTicker ? [pool.equityTicker] : []));
    const rwas = new Set(TRACKED_POOLS.flatMap((pool) => pool.rwaId ? [pool.rwaId] : []));
    const sources = await Promise.all([
      Promise.all([...tickers].map(async (ticker) => [ticker, await fetchEquity(ticker)] as const)),
      Promise.all([...rwas].map(async (id) => [id, await fetchRwaDetail(id)] as const)),
      fetchCoinInsights(undefined, 20),
    ]);
    const [equities, rwaDetails, insights] = sources;
    for (const [ticker, equity] of equities) write(`equities/${ticker}.json`, equity, equity, equity.data.length);
    for (const [id, rwa] of rwaDetails) write(`rwas/${id}.json`, rwa, rwa, 1);
    write("insights.json", insights, insights, insights.data.length);

    const index = JSON.stringify(manifest, null, 2) + "\n";
    if (manifest.totalBytes + Buffer.byteLength(index) >= cap) throw new Error("Snapshot and manifest would exceed 50 MiB");
    const manifestPath = path.join(snapshot, "manifest.json");
    const fd = fs.openSync(manifestPath, "wx");
    written.push(manifestPath);
    try {
      fs.writeFileSync(fd, index);
    } finally {
      fs.closeSync(fd);
    }
    console.log(`Snapshot v1 wrote ${manifest.totalBytes.toLocaleString()} data bytes`);
  } catch (error) {
    for (const file of written.reverse()) fs.unlinkSync(file);
    for (const directory of directories) fs.rmdirSync(directory);
    throw error;
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}

main().catch((error: unknown) => {
  console.error(`Snapshot fetch failed: ${message(error)}`);
  process.exitCode = 1;
});
