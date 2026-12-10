import { getUsMarketSession, isWeekendGapWindow } from "../lib/market-hours";
import type { EvidenceItem, MarketFrame, PairBar, PolicyConfig } from "../lib/types";

export const SIGNAL_WINDOW_HOURS = 6;
const hour = 3600;
const day = 24 * hour;
const minTradesForImbalance = 20;
const sellImbalanceShare = 0.8;
const imbalanceDropPct = -10;
const wickRangePct = 25;
const drawdownPct = -25;
const illiquidVolumeMultiple = 10;

export type DangerKind =
  | "liquidity_outflow" | "sell_imbalance" | "volume_drought" | "wick_shock"
  | "drawdown_illiquid" | "closed_spread" | "source_disagreement";

export interface DangerSignal {
  kind: DangerKind;
  severity: "exit" | "warn";
  value: number;
  threshold: number;
  message: string;
}

export interface SignalMetadata {
  liquidityEventsSupported: boolean;
  liquidityEventsStatus: number;
  netOutflowUsd: number | null;
  netOutflowPct: number | null;
  // Null until the history covers a full 24 hours.
  trailing24hVolumeUsd: number | null;
  prior24hVolumeUsd: number | null;
  change24hPct: number | null;
  barRangePct: number;
  tradesInWindow: number;
  sellSharePct: number | null;
  spreadPct: number | null;
  extendedSpreadPct: number | null;
  marketOpen: boolean | null;
  preClose: boolean;
}

export interface SignalReport {
  dangers: DangerSignal[];
  evidence: EvidenceItem[];
  metadata: SignalMetadata;
}

/** Rounds to 6 significant digits so receipts stay compact and deterministic. */
export function sig(value: number, digits = 6): number {
  if (!Number.isFinite(value) || value === 0) return value;
  return Number(value.toPrecision(digits));
}

function volumeBetween(history: readonly PairBar[], from: number, to: number) {
  let sum = 0;
  for (const bar of history) if (bar.ts >= from && bar.ts < to) sum += bar.volumeUsd;
  return sum;
}

function closeAtOrBefore(history: readonly PairBar[], ts: number): PairBar | null {
  for (let i = history.length - 1; i >= 0; i--) if (history[i].ts <= ts) return history[i];
  return null;
}

const pct = (value: number) => `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
const usd = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;

export function evaluateSignals(frame: MarketFrame, policy: PolicyConfig): SignalReport {
  const { bar, history, pool } = frame;
  const barStart = frame.ts - hour;
  const dangers: DangerSignal[] = [];
  const evidence: EvidenceItem[] = [];

  // 1. CoinGecko liquidity events: DLMM Pro only. Classic DLMM returns HTTP 400 and is recorded as unsupported.
  const { liquidityEvents: liquidity } = frame;
  let netOutflowUsd: number | null = null;
  let netOutflowPct: number | null = null;
  let addUsd = 0;
  let removeUsd = 0;
  if (liquidity.supported) {
    for (const event of liquidity.events) {
      if (event.ts <= frame.ts - SIGNAL_WINDOW_HOURS * hour || event.ts > frame.ts) continue;
      if (event.kind === "add") addUsd += event.volumeUsd;
      else removeUsd += event.volumeUsd;
    }
    netOutflowUsd = removeUsd - addUsd;
    const before = frame.poolTvlUsd + Math.max(0, netOutflowUsd);
    netOutflowPct = before > 0 ? 100 * netOutflowUsd / before : 0;
    if (netOutflowUsd > 0 && netOutflowPct > policy.maxLiquidityOutflowPct) {
      dangers.push({
        kind: "liquidity_outflow", severity: "exit", value: netOutflowPct, threshold: policy.maxLiquidityOutflowPct,
        message: `${usd(netOutflowUsd)} net liquidity left in ${SIGNAL_WINDOW_HOURS}h (${netOutflowPct.toFixed(1)}% of pool, limit ${policy.maxLiquidityOutflowPct}%).`,
      });
    }
  }
  evidence.push({
    source: "coingecko", label: "liquidity_events", endpoint: liquidity.endpoint, fetchedAt: liquidity.fetchedAt, ts: frame.ts,
    values: liquidity.supported
      ? { liquidityEventsSupported: true, windowHours: SIGNAL_WINDOW_HOURS, addUsd: sig(addUsd), removeUsd: sig(removeUsd),
        netOutflowPct: sig(netOutflowPct ?? 0), poolTvlUsd: sig(frame.poolTvlUsd) }
      : { liquidityEventsSupported: false, httpStatus: liquidity.status },
  });

  // 2. Trade flow and OHLCV collapse, on every pool.
  const covered = history.length > 0 && history[0].ts <= frame.ts - day;
  const trailing24hVolumeUsd = covered ? volumeBetween(history, frame.ts - day, frame.ts) : null;
  const prior24hVolumeUsd = history.length > 0 && history[0].ts <= frame.ts - 2 * day
    ? volumeBetween(history, frame.ts - 2 * day, frame.ts - day) : null;
  const dayAgo = covered ? closeAtOrBefore(history, barStart - day) : null;
  const change24hPct = dayAgo && dayAgo.close > 0 ? 100 * (bar.close / dayAgo.close - 1) : null;
  const barRangePct = bar.close > 0 ? 100 * (bar.high - bar.low) / bar.close : 0;

  const windowTrades = frame.trades.filter((t) => t.ts > frame.ts - SIGNAL_WINDOW_HOURS * hour && t.ts <= frame.ts);
  let sellSharePct: number | null = null;
  if (windowTrades.length >= minTradesForImbalance) {
    let sells = 0;
    let total = 0;
    for (const trade of windowTrades) {
      total += trade.volumeUsd;
      if (trade.kind === "sell") sells += trade.volumeUsd;
    }
    sellSharePct = total > 0 ? 100 * sells / total : null;
    if (sellSharePct !== null && sellSharePct >= sellImbalanceShare * 100) {
      const sixAgo = closeAtOrBefore(history, barStart - SIGNAL_WINDOW_HOURS * hour);
      const change6h = sixAgo && sixAgo.close > 0 ? 100 * (bar.close / sixAgo.close - 1) : 0;
      const severe = change6h <= imbalanceDropPct;
      dangers.push({
        kind: "sell_imbalance", severity: severe ? "exit" : "warn", value: sellSharePct, threshold: sellImbalanceShare * 100,
        message: `${sellSharePct.toFixed(0)}% of ${windowTrades.length} trades by volume were sells in ${SIGNAL_WINDOW_HOURS}h` +
          (severe ? ` while price fell ${pct(change6h)}.` : "."),
      });
    }
  }
  if (trailing24hVolumeUsd !== null && trailing24hVolumeUsd < policy.minDailyVolumeUsd) {
    // Stock pools go quiet every weekend by design; a drought there is context, not a reason to sell.
    const weekendLull = pool.assetClass === "tokenized_stock" && isWeekendGapWindow(frame.ts * 1000);
    dangers.push({
      kind: "volume_drought", severity: weekendLull ? "warn" : "exit", value: trailing24hVolumeUsd,
      threshold: policy.minDailyVolumeUsd,
      message: `Only ${usd(trailing24hVolumeUsd)} traded in 24h (minimum ${usd(policy.minDailyVolumeUsd)})` +
        (weekendLull ? " during the weekend lull." : "."),
    });
  }
  const volumeCollapsing = trailing24hVolumeUsd !== null &&
    (prior24hVolumeUsd === null || trailing24hVolumeUsd < 0.5 * prior24hVolumeUsd);
  if (barRangePct > wickRangePct && volumeCollapsing) {
    dangers.push({
      kind: "wick_shock", severity: "exit", value: barRangePct, threshold: wickRangePct,
      message: `One-hour range of ${barRangePct.toFixed(1)}% on collapsing volume.`,
    });
  }
  if (change24hPct !== null && change24hPct <= drawdownPct && trailing24hVolumeUsd !== null &&
      trailing24hVolumeUsd < illiquidVolumeMultiple * policy.minDailyVolumeUsd) {
    dangers.push({
      kind: "drawdown_illiquid", severity: "exit", value: change24hPct, threshold: drawdownPct,
      message: `Price ${pct(change24hPct)} in 24h into thin volume (${usd(trailing24hVolumeUsd)}).`,
    });
  }
  evidence.push({
    source: "coingecko", label: "ohlcv_hour", endpoint: frame.sources.ohlcv.endpoint, fetchedAt: frame.sources.ohlcv.fetchedAt,
    ts: bar.ts,
    values: {
      pairClose: sig(bar.close), usdClose: sig(bar.usdClose), quoteUsd: sig(bar.quoteUsd), volumeUsd: sig(bar.volumeUsd),
      trailing24hVolumeUsd: trailing24hVolumeUsd === null ? null : sig(trailing24hVolumeUsd),
      change24hPct: change24hPct === null ? null : sig(change24hPct, 4), barRangePct: sig(barRangePct, 4),
      synthetic: bar.synthetic,
    },
  });
  if (windowTrades.length > 0) {
    evidence.push({
      source: "coingecko", label: "trades", endpoint: frame.sources.trades.endpoint, fetchedAt: frame.sources.trades.fetchedAt,
      ts: windowTrades[windowTrades.length - 1].ts,
      values: { tradesInWindow: windowTrades.length, sellSharePct: sellSharePct === null ? null : sig(sellSharePct, 4) },
    });
  }

  // 3. Tokenized stocks: pool price against the NYSE/Nasdaq reference.
  let spreadPct: number | null = null;
  let extendedSpreadPct: number | null = null;
  let marketOpen: boolean | null = null;
  let preClose = false;
  if (pool.assetClass === "tokenized_stock" && frame.equity) {
    const session = getUsMarketSession(frame.ts * 1000);
    marketOpen = session.isOpen;
    preClose = session.isOpen && (session.minutesUntilClose ?? Infinity) <= policy.preCloseParkMinutes;
    const anchor = frame.equity.lastRegularClose;
    const extended = frame.equity.latestExtended;
    if (anchor && anchor.close > 0) spreadPct = 100 * (bar.usdClose / anchor.close - 1);
    if (!session.isOpen && extended && anchor && extended.ts > anchor.ts && extended.close > 0) {
      extendedSpreadPct = 100 * (bar.usdClose / extended.close - 1);
    }
    if (spreadPct !== null) {
      const closedRule = !session.isOpen || preClose;
      const threshold = closedRule ? policy.maxClosedSpreadPct : policy.maxSourceDisagreementPct;
      if (Math.abs(spreadPct) > threshold) {
        const where = !session.isOpen ? "while the market is closed" : preClose ? "before the close" : "during regular hours";
        dangers.push({
          kind: closedRule ? "closed_spread" : "source_disagreement", severity: "exit", value: spreadPct, threshold,
          message: `Pool ${pct(spreadPct)} vs ${frame.equity.ticker} last regular close ${where} (limit ±${threshold}%).`,
        });
      }
    }
    evidence.push({
      source: "yahoo_finance", label: "equity_reference", endpoint: frame.equity.endpoint, fetchedAt: frame.equity.fetchedAt,
      ts: anchor?.ts ?? frame.ts,
      values: {
        ticker: frame.equity.ticker, marketOpen, session: session.session,
        regularClose: anchor ? sig(anchor.close) : null, spreadPct: spreadPct === null ? null : sig(spreadPct, 4),
        extendedClose: extended && anchor && extended.ts > anchor.ts ? sig(extended.close) : null,
        extendedSpreadPct: extendedSpreadPct === null ? null : sig(extendedSpreadPct, 4),
      },
    });
  }

  for (const note of frame.insights) {
    if (!frame.sources.insights) break;
    evidence.push({
      source: "coingecko", label: "insight", endpoint: frame.sources.insights.endpoint,
      fetchedAt: frame.sources.insights.fetchedAt, ts: Math.floor(Date.parse(note.postedAt) / 1000),
      values: { title: note.title, relatedCoinIds: note.relatedCoinIds.join(",") },
    });
  }

  return {
    dangers,
    evidence,
    metadata: {
      liquidityEventsSupported: liquidity.supported, liquidityEventsStatus: liquidity.status,
      netOutflowUsd, netOutflowPct, trailing24hVolumeUsd, prior24hVolumeUsd, change24hPct, barRangePct,
      tradesInWindow: windowTrades.length, sellSharePct, spreadPct, extendedSpreadPct, marketOpen, preClose,
    },
  };
}
