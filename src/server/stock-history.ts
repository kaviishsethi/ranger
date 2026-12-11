import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getUsMarketSession } from "../lib/market-hours";
import { TRACKED_POOLS } from "../lib/pools";
import type { EquityRefBar } from "../lib/types";

export interface StockHistory {
  symbol: string;
  date: string;
  prices: number[];
}

// Snapshot bars are stamped at the *start* of an hour. Exclude extended hours,
// unfinished sessions and dates missing their last regular bar.
export function sessionCloses(bars: EquityRefBar[], fetchedAt: string) {
  const cutoff = Date.parse(fetchedAt);
  const closes = new Map<string, number>();
  for (let i = bars.length - 1; i >= 0 && closes.size < 30; i--) {
    const bar = bars[i];
    if (bar.session !== "regular" || !Number.isFinite(bar.close) || bar.close <= 0) continue;
    const start = bar.ts * 1000;
    const day = new Date(start).toISOString().slice(0, 10);
    if (closes.has(day)) continue;
    const end = Date.parse(getUsMarketSession(start).nextCloseIso);
    if (start < end && start + 3_600_000 >= end && end <= cutoff) closes.set(day, bar.close);
  }
  return { date: closes.keys().next().value ?? "", prices: [...closes.values()].reverse() };
}

export function stockHistory(): StockHistory[] {
  const stocks = new Map(TRACKED_POOLS.filter(p => p.equityTicker).map(p => [p.tokenX.symbol, p.equityTicker!]));
  return Array.from(stocks, ([symbol, ticker]) => {
    const file = join(process.cwd(), "data/snapshots/v1/equities", ticker + ".json");
    const { data, fetchedAt } = JSON.parse(readFileSync(file, "utf8"));
    return { symbol, ...sessionCloses(data, fetchedAt) };
  });
}
