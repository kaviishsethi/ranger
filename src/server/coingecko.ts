import { setTimeout as delay } from "node:timers/promises";
import type {
  LiquidityEvent,
  LiquidityEventsResult,
  OhlcvBar,
  PriceBar,
  SourceResult,
  TradeRecord,
} from "../lib/types";
import { isObject, readArray, readJson, readNumber, readObject, readString, request } from "./http";

const api = "https://pro-api.coingecko.com/api/v3";
const solana = "/onchain/networks/solana";
const maxTradeRange = 30 * 24 * 60 * 60;
const liquidityUnsupported = "Liquidity events are not tracked for this network or DEX.";

type Query = Record<string, string | number | boolean | undefined>;
type Currency = "usd" | "token";
export type OhlcvTimeframe = "second" | "minute" | "hour" | "day";

export interface PoolOhlcvOptions {
  aggregate?: number;
  limit?: number;
  beforeTimestamp?: number;
  currency?: Currency;
  token?: "base" | "quote";
  includeEmptyIntervals?: boolean;
  signal?: AbortSignal;
}

export interface PagedOhlcvOptions extends PoolOhlcvOptions {
  /** Earliest candle start to include, in Unix seconds. */
  fromTimestamp?: number;
  maxPages?: number;
}

export interface TokenOhlcvBar extends PriceBar {
  volumeToken: number;
}

interface LiquidityEventsOptions {
  kind?: LiquidityEvent["kind"];
  volumeInUsdGreaterThan?: number;
  cursor?: string;
  perPage?: number;
}

interface PoolResource {
  id: string;
  type: string;
  attributes: Record<string, unknown> & { address: string; name: string };
  relationships?: Record<string, unknown>;
}

interface RwaMarketsData {
  current_price: number | null;
  market_cap: number | null;
  total_volume: number | null;
}

export type RwaAssetType = "stock" | "commodity" | "etf";

interface RwaAsset {
  id: string;
  symbol: string;
  name: string;
  asset_type: RwaAssetType;
  tokenized_market_data?: RwaMarketsData | null;
}

interface RwaDetail extends RwaAsset {
  tokens?: Record<string, unknown>[];
}

interface CoinInsight {
  title: string;
  description: string;
  related_coin_ids: string[];
  posted_at: string;
}

function poolPath(address: string): string {
  return `${solana}/pools/${encodeURIComponent(address)}`;
}

function buildEndpoint(path: string, params: Query = {}): string {
  const url = new URL(api + path);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  return url.toString();
}

const MAX_CG_IN_FLIGHT = 4;
let cgInFlight = 0;
const cgWaiters: (() => void)[] = [];

async function withCoinGeckoSlot<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  while (cgInFlight >= MAX_CG_IN_FLIGHT) {
    await new Promise<void>((resolve, reject) => {
      const ready = () => {
        signal?.removeEventListener("abort", aborted);
        resolve();
      };
      const aborted = () => {
        const index = cgWaiters.indexOf(ready);
        if (index !== -1) cgWaiters.splice(index, 1);
        reject(signal?.reason);
      };
      cgWaiters.push(ready);
      signal?.addEventListener("abort", aborted, { once: true });
    });
    if (signal?.aborted) {
      cgWaiters.shift()?.();
      signal.throwIfAborted();
    }
  }
  cgInFlight++;
  try {
    return await fn();
  } finally {
    cgInFlight--;
    cgWaiters.shift()?.();
  }
}

async function requestCoinGecko(endpoint: string, signal?: AbortSignal): Promise<Response> {
  const key = process.env.COINGECKO_API_KEY?.trim();
  if (!key) throw new Error("COINGECKO_API_KEY is required for CoinGecko Pro requests");

  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await withCoinGeckoSlot(() => request(endpoint, { headers: { "x-cg-pro-api-key": key }, signal }), signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt === 3) throw error;
      await delay(250 * 2 ** attempt, undefined, { signal });
      continue;
    }
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === 3) return response;

    const retryAfter = response.headers.get("retry-after");
    const wait = retryAfter && /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Date.parse(retryAfter ?? "") - Date.now();
    await response.body?.cancel().catch(() => undefined);
    await delay(Math.min(10_000, Math.max(250 * 2 ** attempt, wait || 0)), undefined, { signal });
  }
}

async function get<T>(
  path: string,
  params: Query,
  parse: (body: unknown) => T,
  signal?: AbortSignal,
): Promise<SourceResult<T>> {
  const endpoint = buildEndpoint(path, params);
  const response = await requestCoinGecko(endpoint, signal);
  const body = await readJson(response, endpoint);
  return { data: parse(body), endpoint, fetchedAt: new Date().toISOString() };
}

function parsePool(value: unknown): PoolResource {
  const pool = readObject(value, "CoinGecko pool");
  const attributes = readObject(pool.attributes, "CoinGecko pool attributes");
  return {
    ...pool,
    id: readString(pool.id, "CoinGecko pool ID"),
    type: readString(pool.type, "CoinGecko pool type"),
    attributes: {
      ...attributes,
      address: readString(attributes.address, "CoinGecko pool address"),
      name: readString(attributes.name, "CoinGecko pool name"),
    },
    relationships: isObject(pool.relationships) ? pool.relationships : undefined,
  };
}

function parseIncluded(value: unknown): Record<string, unknown>[] {
  return value === undefined
    ? []
    : readArray(value, "CoinGecko included resources").map((entry) => readObject(entry, "CoinGecko resource"));
}

export function fetchPoolMeta(poolAddress: string, signal?: AbortSignal) {
  return get(poolPath(poolAddress), { include: "base_token,quote_token,dex" }, (body) => {
    const payload = readObject(body, "CoinGecko pool response");
    return { ...parsePool(payload.data), included: parseIncluded(payload.included) };
  }, signal);
}

function parseOhlcv(body: unknown, currency: Currency): (OhlcvBar | TokenOhlcvBar)[] {
  const payload = readObject(body, "CoinGecko OHLCV response");
  const resource = readObject(payload.data, "CoinGecko OHLCV data");
  const attributes = readObject(resource.attributes, "CoinGecko OHLCV attributes");
  return readArray(attributes.ohlcv_list, "CoinGecko OHLCV list").map((value) => {
    const [ts, open, high, low, close, amount] = readArray(value, "CoinGecko OHLCV candle")
      .map((field) => readNumber(field, "CoinGecko OHLCV field"));
    if (!Number.isSafeInteger(ts) || ts < 0 || amount === undefined) {
      throw new Error("Invalid CoinGecko OHLCV candle");
    }
    const bar = { ts, open, high, low, close };
    return currency === "token" ? { ...bar, volumeToken: amount } : { ...bar, volumeUsd: amount };
  }).sort((a, b) => a.ts - b.ts);
}

export function fetchPoolOhlcv(
  poolAddress: string, timeframe: OhlcvTimeframe, opts?: PoolOhlcvOptions & { currency?: "usd" },
): Promise<SourceResult<OhlcvBar[]>>;
export function fetchPoolOhlcv(
  poolAddress: string, timeframe: OhlcvTimeframe, opts: PoolOhlcvOptions & { currency: "token" },
): Promise<SourceResult<TokenOhlcvBar[]>>;
export function fetchPoolOhlcv(
  poolAddress: string, timeframe: OhlcvTimeframe, opts: PoolOhlcvOptions,
): Promise<SourceResult<(OhlcvBar | TokenOhlcvBar)[]>>;
export function fetchPoolOhlcv(
  poolAddress: string, timeframe: OhlcvTimeframe, opts: PoolOhlcvOptions = {},
) {
  const currency = opts.currency ?? "usd";
  return get(`${poolPath(poolAddress)}/ohlcv/${timeframe}`, {
    aggregate: opts.aggregate,
    limit: opts.limit,
    before_timestamp: opts.beforeTimestamp,
    currency,
    token: opts.token,
    include_empty_intervals: opts.includeEmptyIntervals,
  }, (body) => parseOhlcv(body, currency), opts.signal);
}

export function fetchPoolOhlcvPaged(
  poolAddress: string, timeframe: OhlcvTimeframe, opts?: PagedOhlcvOptions & { currency?: "usd" },
): Promise<SourceResult<OhlcvBar[]>>;
export function fetchPoolOhlcvPaged(
  poolAddress: string, timeframe: OhlcvTimeframe, opts: PagedOhlcvOptions & { currency: "token" },
): Promise<SourceResult<TokenOhlcvBar[]>>;
export function fetchPoolOhlcvPaged(
  poolAddress: string, timeframe: OhlcvTimeframe, opts: PagedOhlcvOptions,
): Promise<SourceResult<(OhlcvBar | TokenOhlcvBar)[]>>;
export async function fetchPoolOhlcvPaged(
  poolAddress: string, timeframe: OhlcvTimeframe, opts: PagedOhlcvOptions = {},
) {
  const { limit = 1000, maxPages = 10, fromTimestamp } = opts;
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new Error("CoinGecko OHLCV maxPages must be a positive integer");
  }

  let page = await fetchPoolOhlcv(poolAddress, timeframe, { ...opts, limit });
  const { endpoint, fetchedAt } = page;
  const bars = new Map<number, OhlcvBar | TokenOhlcvBar>();
  for (let index = 0; ; index++) {
    for (const bar of page.data) {
      if ((fromTimestamp === undefined || bar.ts >= fromTimestamp) && !bars.has(bar.ts)) {
        bars.set(bar.ts, bar);
      }
    }
    const oldest = page.data[0];
    if (!oldest || page.data.length < limit || index + 1 >= maxPages ||
        (fromTimestamp !== undefined && oldest.ts <= fromTimestamp)) break;
    const beforeTimestamp = oldest.ts - 1;
    const nextPage = await fetchPoolOhlcv(poolAddress, timeframe, { ...opts, limit, beforeTimestamp });
    if (nextPage.data.length > 0 && nextPage.data[0].ts >= oldest.ts) {
      throw new Error("CoinGecko OHLCV pagination did not advance");
    }
    page = nextPage;
  }

  return { data: [...bars.values()].sort((a, b) => a.ts - b.ts), endpoint, fetchedAt };
}

function parseTimestamp(value: unknown): number {
  const timestamp = Date.parse(readString(value, "CoinGecko block timestamp"));
  if (!Number.isFinite(timestamp)) throw new Error("Invalid CoinGecko block timestamp");
  return Math.floor(timestamp / 1000);
}

function parseTrade(attributes: Record<string, unknown>): TradeRecord {
  const { kind } = attributes;
  if (kind !== "buy" && kind !== "sell") throw new Error("Invalid CoinGecko trade kind");
  const buy = kind === "buy";
  return {
    txHash: readString(attributes.tx_hash, "CoinGecko trade hash"),
    ts: parseTimestamp(attributes.block_timestamp),
    kind,
    volumeUsd: readNumber(attributes.volume_in_usd, "CoinGecko trade USD volume"),
    priceUsd: readNumber(buy ? attributes.price_to_in_usd : attributes.price_from_in_usd, "CoinGecko trade base price"),
    baseAmount: readNumber(buy ? attributes.to_token_amount : attributes.from_token_amount, "CoinGecko trade base amount"),
    quoteAmount: readNumber(buy ? attributes.from_token_amount : attributes.to_token_amount, "CoinGecko trade quote amount"),
    fromAddress: readString(attributes.tx_from_address, "CoinGecko trade sender"),
  };
}

function parseEvent(attributes: Record<string, unknown>): LiquidityEvent {
  const { kind } = attributes;
  if (kind !== "add" && kind !== "remove") throw new Error("Invalid CoinGecko liquidity event kind");
  return {
    txHash: readString(attributes.tx_hash, "CoinGecko liquidity event hash"),
    blockNumber: readNumber(attributes.block_number, "CoinGecko liquidity event block"),
    ts: parseTimestamp(attributes.block_timestamp),
    kind,
    volumeUsd: readNumber(attributes.volume_in_usd, "CoinGecko liquidity event USD volume"),
    baseAmount: readNumber(attributes.base_token_amount, "CoinGecko liquidity event base amount"),
    quoteAmount: readNumber(attributes.quote_token_amount, "CoinGecko liquidity event quote amount"),
    fromAddress: readString(attributes.tx_from_address, "CoinGecko liquidity event sender"),
  };
}

function parseEvents<T>(body: unknown, parse: (attributes: Record<string, unknown>) => T) {
  const payload = readObject(body, "CoinGecko event response");
  const data = readArray(payload.data, "CoinGecko event list").map((row) =>
    parse(readObject(readObject(row, "CoinGecko event").attributes, "CoinGecko event attributes"))
  );
  const next = isObject(payload.meta) ? payload.meta.next_cursor : undefined;
  return { data, nextCursor: next == null ? undefined : readString(next, "CoinGecko cursor") };
}

const chronological = (a: { ts: number }, b: { ts: number }) => a.ts - b.ts;

export function fetchPoolTrades(poolAddress: string, signal?: AbortSignal) {
  return get(`${poolPath(poolAddress)}/trades`, { per_page: 300 }, (body) =>
    parseEvents(body, parseTrade).data.sort(chronological), signal);
}

export async function fetchPoolTradesRange(
  poolAddress: string, fromSec: number, toSec: number,
): Promise<SourceResult<TradeRecord[]>> {
  if (!Number.isSafeInteger(fromSec) || !Number.isSafeInteger(toSec) || fromSec < 0 || toSec < fromSec) {
    throw new Error("CoinGecko trades range requires ordered nonnegative Unix seconds");
  }

  const path = `${poolPath(poolAddress)}/trades/range`;
  const per_page = 300;
  const endpoint = buildEndpoint(path, { from: fromSec, to: Math.min(toSec, fromSec + maxTradeRange), per_page });
  const trades: TradeRecord[] = [];
  for (let from = fromSec; from <= toSec; from += maxTradeRange + 1) {
    const to = Math.min(toSec, from + maxTradeRange);
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const { data: page } = await get(path, { from, to, per_page, cursor }, (body) => parseEvents(body, parseTrade));
      for (const trade of page.data) {
        if (trade.ts >= from && trade.ts <= to) trades.push(trade);
      }
      cursor = page.nextCursor;
      if (cursor) {
        if (cursors.has(cursor)) throw new Error("CoinGecko trade pagination did not advance");
        cursors.add(cursor);
      }
    } while (cursor);
  }
  return { data: trades.sort(chronological), endpoint, fetchedAt: new Date().toISOString() };
}

export async function fetchLiquidityEvents(
  poolAddress: string, opts: LiquidityEventsOptions = {}, signal?: AbortSignal,
): Promise<LiquidityEventsResult> {
  const endpoint = buildEndpoint(`${poolPath(poolAddress)}/liquidity_events`, {
    kind: opts.kind,
    volume_in_usd_greater_than: opts.volumeInUsdGreaterThan,
    cursor: opts.cursor,
    per_page: opts.perPage,
  });
  const response = await requestCoinGecko(endpoint, signal);
  const { status } = response;
  const fetchedAt = new Date().toISOString();
  if (status === 400) {
    const body: unknown = await response.json().catch(() => undefined);
    const error = isObject(body) && isObject(body.status) ? body.status.error_message : undefined;
    if (error === liquidityUnsupported) {
      return { supported: false, status, events: [], note: liquidityUnsupported, endpoint, fetchedAt };
    }
    throw new Error("pro-api.coingecko.com returned HTTP 400");
  }
  const { data: events } = parseEvents(await readJson(response, endpoint), parseEvent);
  return { supported: true, status, events: events.sort(chronological), endpoint, fetchedAt };
}

export function fetchTokenTopPools(mintAddress: string, page?: number, signal?: AbortSignal) {
  return get(`${solana}/tokens/${encodeURIComponent(mintAddress)}/pools`, {
    page,
    include: "base_token,quote_token,dex",
  }, (body) => {
    const payload = readObject(body, "CoinGecko top pools response");
    return {
      pools: readArray(payload.data, "CoinGecko top pools list").map(parsePool),
      included: parseIncluded(payload.included),
    };
  }, signal);
}

function parseRwaAsset(value: unknown): RwaAsset {
  const asset = readObject(value, "CoinGecko RWA");
  const type = asset.asset_type;
  if (type !== "stock" && type !== "commodity" && type !== "etf") {
    throw new Error("Invalid CoinGecko RWA asset type");
  }
  const market = asset.tokenized_market_data;
  const marketData = isObject(market) ? market : undefined;
  const marketNumber = (field: string) => marketData?.[field] == null
    ? null
    : readNumber(marketData[field], `CoinGecko RWA ${field}`);
  return {
    ...asset,
    id: readString(asset.id, "CoinGecko RWA ID"),
    symbol: readString(asset.symbol, "CoinGecko RWA symbol"),
    name: readString(asset.name, "CoinGecko RWA name"),
    asset_type: type,
    tokenized_market_data: marketData ? {
      ...marketData,
      current_price: marketNumber("current_price"),
      market_cap: marketNumber("market_cap"),
      total_volume: marketNumber("total_volume"),
    } : null,
  };
}

export function fetchRwaDetail(rwaId: string, signal?: AbortSignal): Promise<SourceResult<RwaDetail>> {
  return get(`/rwas/${encodeURIComponent(rwaId)}`, {
    tokens: true,
    tokenized_market_data: true,
  }, (body) => {
    const asset = readObject(body, "CoinGecko RWA detail");
    return {
      ...parseRwaAsset(asset),
      tokens: asset.tokens === undefined
        ? undefined
        : readArray(asset.tokens, "CoinGecko RWA tokens").map((token) => readObject(token, "CoinGecko RWA token")),
    };
  }, signal);
}

export function fetchRwaMarkets(assetType?: RwaAssetType) {
  return get("/rwas/markets", { asset_type: assetType }, (body) =>
    readArray(body, "CoinGecko RWA markets").map(parseRwaAsset)
  );
}

export function fetchCoinInsights(coinId?: string, perPage?: number): Promise<SourceResult<CoinInsight[]>> {
  return get("/insights", { coin_id: coinId, per_page: perPage }, (body) =>
    readArray(body, "CoinGecko insights").map((value) => {
      const insight = readObject(value, "CoinGecko insight");
      return {
        title: readString(insight.title, "CoinGecko insight title"),
        description: readString(insight.description, "CoinGecko insight description"),
        related_coin_ids: readArray(insight.related_coin_ids, "CoinGecko insight coin IDs")
          .map((id) => readString(id, "CoinGecko insight coin ID")),
        posted_at: readString(insight.posted_at, "CoinGecko insight timestamp"),
      };
    })
  );
}

/** Mark by contract address, independent of whichever LP venue is being screened. */
export function fetchPortfolioMarks(mints: string[], signal?: AbortSignal) {
  return get("/simple/token_price/solana", {
    contract_addresses: mints.join(","), vs_currencies: "usd", include_last_updated_at: true,
  }, (body) => {
    const prices = readObject(body, "USD token marks");
    return Object.fromEntries(mints.map((mint) => {
      const row = readObject(prices[mint], "Missing token mark");
      const price = readNumber(row.usd, "USD price");
      const at = readNumber(row.last_updated_at, "Quote time");
      const age = Date.now() / 1000 - at;
      if (!(price > 0) || !Number.isSafeInteger(at) || age < -30 || age > 300) throw new Error("Stale token mark");
      return [mint, { price, at }];
    }));
  }, signal);
}

// Category membership is by CoinGecko ID. A symbol is never a mint identifier.
export function solanaPlatforms(signal: AbortSignal) {
  return get("/coins/list", { include_platform: true }, body => {
    const result = new Map<string, string>();
    for (const coin of readArray(body, "Coin list")) {
      if (isObject(coin) && typeof coin.id === "string" && isObject(coin.platforms) && typeof coin.platforms.solana === "string") {
        result.set(coin.id, coin.platforms.solana);
      }
    }
    return result;
  }, signal);
}

export function tokenizedProducts(page: number, signal: AbortSignal) {
  return get("/coins/markets", {
    vs_currency: "usd", category: "tokenized-products", per_page: 250, page,
  }, body => readArray(body, "Tokenized products").map(item => {
    const coin = readObject(item, "Tokenized product");
    return { id: readString(coin.id, "Coin ID"), name: readString(coin.name, "Name"), symbol: readString(coin.symbol, "Symbol") };
  }), signal);
}
