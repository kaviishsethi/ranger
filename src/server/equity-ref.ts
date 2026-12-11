import { getUsMarketSession } from "../lib/market-hours";
import type { EquityRefBar, SourceResult } from "../lib/types";
import { readArray, readJson, readNumber, readObject, request } from "./http";

const hourSec = 3600;

function parseYahooBars(body: unknown): EquityRefBar[] {
  const payload = readObject(body, "Yahoo Finance response");
  const chart = readObject(payload.chart, "Yahoo Finance chart");
  const [result] = readArray(chart.result, "Yahoo Finance chart results");
  const series = readObject(result, "Yahoo Finance chart series");
  const timestamps = readArray(series.timestamp, "Yahoo Finance timestamps");
  const indicators = readObject(series.indicators, "Yahoo Finance indicators");
  const [quote] = readArray(indicators.quote, "Yahoo Finance quotes");
  const fields = readObject(quote, "Yahoo Finance quote");
  const opens = readArray(fields.open, "Yahoo Finance opening prices");
  const highs = readArray(fields.high, "Yahoo Finance high prices");
  const lows = readArray(fields.low, "Yahoo Finance low prices");
  const closes = readArray(fields.close, "Yahoo Finance closing prices");

  return timestamps.flatMap((timestamp, i): EquityRefBar[] => {
    const open = opens[i];
    const high = highs[i];
    const low = lows[i];
    const close = closes[i];
    if (open == null || high == null || low == null || close == null) return [];

    const ts = readNumber(timestamp, "Yahoo Finance timestamp");
    const { session } = getUsMarketSession(ts * 1000);
    if (session !== "regular" && session !== "pre" && session !== "post") return [];

    return [{
      ts,
      open: readNumber(open, "Yahoo Finance open"),
      high: readNumber(high, "Yahoo Finance high"),
      low: readNumber(low, "Yahoo Finance low"),
      close: readNumber(close, "Yahoo Finance close"),
      session,
    }];
  }).sort((a, b) => a.ts - b.ts);
}

export async function fetchYahooEquityBars(ticker: string, signal?: AbortSignal): Promise<SourceResult<EquityRefBar[]>> {
  const symbol = ticker.trim().toUpperCase();
  if (!symbol) throw new Error("A Yahoo Finance equity ticker is required");
  const endpoint = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1h&range=1y&includePrePost=true`;
  const response = await request(endpoint, { headers: { "user-agent": "Mozilla/5.0" }, signal });
  return {
    data: parseYahooBars(await readJson(response, endpoint)),
    endpoint,
    fetchedAt: new Date().toISOString(),
  };
}

function barEnd(bar: EquityRefBar): number {
  if (bar.session === "post") return bar.ts + hourSec;
  const { nextOpenIso, nextCloseIso } = getUsMarketSession(bar.ts * 1000);
  const boundary = bar.session === "pre" ? nextOpenIso : nextCloseIso;
  return Math.min(bar.ts + hourSec, Date.parse(boundary) / 1000);
}

function latestCompletedBar(
  bars: readonly EquityRefBar[], tsSec: number, regular: boolean,
): EquityRefBar | null {
  let latest: EquityRefBar | null = null;
  for (const bar of bars) {
    if ((bar.session === "regular") === regular && bar.ts < tsSec &&
        (!latest || bar.ts > latest.ts) &&
        (bar.ts + hourSec <= tsSec || barEnd(bar) <= tsSec)) {
      latest = bar;
    }
  }
  return latest;
}

/** Yahoo timestamps the start of each bar. Its close is known only after the bar ends. */
export function getLastRegularCloseAt(bars: readonly EquityRefBar[], tsSec: number): EquityRefBar | null {
  return latestCompletedBar(bars, tsSec, true);
}

export function getLatestExtendedPrintAt(bars: readonly EquityRefBar[], tsSec: number): EquityRefBar | null {
  return latestCompletedBar(bars, tsSec, false);
}

type PythEquityPriceResult = { configured: false } | ({
  configured: true;
} & SourceResult<{ feedId: number; priceUsd: number; ts: number }>);

export async function fetchPythProEquityPrice(feedId: number | string): Promise<PythEquityPriceResult> {
  const key = process.env.PYTH_API_KEY?.trim();
  if (!key) return { configured: false };

  const id = Number(feedId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Pyth Pro requires a positive numeric feed ID");

  const endpoint = "https://pyth-lazer.dourolabs.app/v1/latest_price";
  const response = await request(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      channel: "fixed_rate@200ms",
      formats: ["solana"],
      parsed: true,
      priceFeedIds: [id],
      properties: ["price", "exponent"],
    }),
  });
  const body = readObject(await readJson(response, endpoint), "Pyth price response");
  const parsed = readObject(body.parsed, "Pyth parsed response");
  const feeds = readArray(parsed.priceFeeds, "Pyth price feeds");
  const feed = feeds.map((value) => readObject(value, "Pyth price feed")).find((value) => value.priceFeedId === id);
  if (!feed) throw new Error("Pyth omitted the requested price feed");

  const exponent = readNumber(feed.exponent, "Pyth price exponent");
  const priceUsd = readNumber(readNumber(feed.price, "Pyth price") * 10 ** exponent, "Pyth USD price");
  return {
    configured: true,
    data: { feedId: id, priceUsd, ts: Math.floor(readNumber(parsed.timestampUs, "Pyth timestamp") / 1_000_000) },
    endpoint,
    fetchedAt: new Date().toISOString(),
  };
}
