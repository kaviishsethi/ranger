import type { EquityRefBar, MarketSessionState } from "./types";

const timeZone = "America/New_York";
const dayMs = 86_400_000;
const minuteMs = 60_000;
const openMinute = 9 * 60 + 30;
const preOpenMinute = 4 * 60;

// NYSE and Nasdaq full-day closures for 2025 and 2026. New Year's Day
// 2027 lets the last 2026 session report its next opening correctly.
const holidays = new Set([
  "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18",
  "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27",
  "2025-12-25",
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01",
]);

const earlyCloses = new Set([
  "2025-07-03", "2025-11-28", "2025-12-24", "2026-11-27", "2026-12-24",
]);

const localTime = new Intl.DateTimeFormat("en-CA", {
  timeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const labelTime = new Intl.DateTimeFormat("en-US", {
  timeZone,
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

// Replays revisit the same hourly timestamps and session boundaries across pools and walk-forward offsets.
const EASTERN_CACHE_LIMIT = 20_000;
const easternCache = new Map<number, { date: number; clockMs: number }>();
function easternParts(tsMs: number) {
  const cached = easternCache.get(tsMs);
  if (cached) return cached;
  const parts = Object.fromEntries(localTime.formatToParts(tsMs).map(({ type, value }) => [type, value]));
  const result = {
    date: Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)),
    clockMs: (Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000,
  };
  if (easternCache.size >= EASTERN_CACHE_LIMIT) {
    const oldest = easternCache.keys().next().value;
    if (oldest !== undefined) easternCache.delete(oldest);
  }
  easternCache.set(tsMs, result);
  return result;
}

// Civil dates use a UTC midnight as a sortable day identifier.
function dateKey(date: number) {
  return new Date(date).toISOString().slice(0, 10);
}

function weekend(date: number) {
  const weekday = new Date(date).getUTCDay();
  return weekday === 0 || weekday === 6;
}

function tradingDay(date: number) {
  return !weekend(date) && !holidays.has(dateKey(date));
}

function closeMinute(date: number) {
  return earlyCloses.has(dateKey(date)) ? 13 * 60 : 16 * 60;
}

function easternTimestamp(date: number, minute: number) {
  const utcGuess = date + minute * minuteMs;
  const local = easternParts(utcGuess);
  // Session boundaries occur after the DST transition, so the offset at
  // this guess is also the offset at the actual boundary.
  return utcGuess + (utcGuess - local.date - local.clockMs);
}

function adjacentTradingDay(date: number, direction: 1 | -1) {
  do {
    date += direction * dayMs;
  } while (!tradingDay(date));
  return date;
}

function localSession(tsMs: number) {
  const { date, clockMs } = easternParts(tsMs);
  if (weekend(date)) return { date, session: "closed_weekend" } as const;
  if (holidays.has(dateKey(date))) return { date, session: "closed_holiday" } as const;

  const minute = clockMs / minuteMs;
  const close = closeMinute(date);
  if (minute >= openMinute && minute < close) return { date, session: "regular" } as const;
  if (minute >= preOpenMinute && minute < openMinute) return { date, session: "pre" } as const;
  const postClose = earlyCloses.has(dateKey(date)) ? 17 * 60 : 20 * 60;
  if (minute >= close && minute < postClose) return { date, session: "post" } as const;
  return { date, session: "closed_overnight" } as const;
}

/** Returns regular-session boundaries and a classification in US Eastern time. */
export function getUsMarketSession(tsMs: number): MarketSessionState {
  const cached = sessionCache.get(tsMs);
  if (cached) return { ...cached };
  const { date, session } = localSession(tsMs);
  const isOpen = session === "regular";
  const open = easternTimestamp(date, openMinute);
  const close = easternTimestamp(date, closeMinute(date));
  const todayTrades = tradingDay(date);
  const openDate = todayTrades && tsMs < open ? date : adjacentTradingDay(date, 1);
  const closeDate = todayTrades && tsMs < close ? date : openDate;

  const result = {
    session,
    isOpen,
    minutesUntilClose: isOpen ? Math.ceil((close - tsMs) / minuteMs) : null,
    minutesSinceOpen: isOpen ? Math.floor((tsMs - open) / minuteMs) : null,
    nextOpenIso: new Date(easternTimestamp(openDate, openMinute)).toISOString(),
    nextCloseIso: new Date(easternTimestamp(closeDate, closeMinute(closeDate))).toISOString(),
    etLabel: labelTime.format(tsMs),
  };
  if (sessionCache.size >= EASTERN_CACHE_LIMIT) {
    const oldest = sessionCache.keys().next().value;
    if (oldest !== undefined) sessionCache.delete(oldest);
  }
  sessionCache.set(tsMs, result);
  return { ...result };
}

const sessionCache = new Map<number, MarketSessionState>();

export function isUsRegularOpen(tsMs: number): boolean {
  return localSession(tsMs).session === "regular";
}

export function isWeekendGapWindow(tsMs: number): boolean {
  const { date, session } = localSession(tsMs);
  if (session === "regular") return false;

  const beforeOpen = tradingDay(date) && tsMs < easternTimestamp(date, openMinute);
  const afterClose = tradingDay(date) && tsMs >= easternTimestamp(date, closeMinute(date));
  const previous = afterClose ? date : adjacentTradingDay(date, -1);
  const next = beforeOpen ? date : adjacentTradingDay(date, 1);
  const daysUntilSaturday = 6 - new Date(previous).getUTCDay();
  return previous + daysUntilSaturday * dayMs < next;
}

export function minutesUntilRegularClose(tsMs: number): number | null {
  return getUsMarketSession(tsMs).minutesUntilClose;
}

export function minutesSinceRegularOpen(tsMs: number): number | null {
  return getUsMarketSession(tsMs).minutesSinceOpen;
}

/** Reference timestamps mark the start, including the shortened last regular bar. */
export function equityBarEnd(bar: EquityRefBar): number {
  if (bar.session === "post") return bar.ts + 3600;
  const { nextOpenIso, nextCloseIso } = getUsMarketSession(bar.ts * 1000);
  const boundary = bar.session === "pre" ? nextOpenIso : nextCloseIso;
  return Math.min(bar.ts + 3600, Date.parse(boundary) / 1000);
}
