// Shared display formatting. Every figure passes through here so signs, minus glyphs and precision stay consistent.

const MINUS = "−";

const usd2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const sig = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });

/** $1,234.56, or −$1,234.56. `signed` adds a leading + for gains. */
export function usd(value: number, options: { signed?: boolean; whole?: boolean } = {}) {
  const body = (options.whole ? usd0 : usd2).format(Math.abs(value));
  if (value < 0 && body !== "0" && body !== "0.00") return `${MINUS}$${body}`;
  return `${options.signed && value > 0 ? "+" : ""}$${body}`;
}

export function usdCompact(value: number) {
  return `${value < 0 ? MINUS : ""}$${compact.format(Math.abs(value))}`;
}

/** 1.23%, with an optional sign. */
export function pct(value: number, options: { signed?: boolean; digits?: number } = {}) {
  const digits = options.digits ?? 2;
  const body = Math.abs(value).toFixed(digits);
  const zero = Number(body) === 0;
  return `${!zero && value < 0 ? MINUS : !zero && options.signed && value > 0 ? "+" : ""}${body}%`;
}

/** Pair prices span 1e-6 to 1e5, so they keep six significant digits. */
export function price(value: number) {
  return sig.format(value);
}

export function integer(value: number) {
  return usd0.format(value);
}

/** 2026-12-10 14:00 UTC */
export function utc(ts: number) {
  const iso = new Date(ts * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function isoDay(ts: number) {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

/** Tone for a signed money figure: gains green, losses coral, flat neutral. */
export function tone(value: number) {
  return value > 0.004 ? "text-green" : value < -0.004 ? "text-coral" : "text-ink";
}

/** A signed bin id with a true minus glyph. */
export function binId(id: number) {
  return id < 0 ? `${MINUS}${-id}` : String(id);
}

/** "−57 to 455": a bin span that never reads as a double hyphen. */
export function binSpan(lower: number, upper: number) {
  return `${binId(lower)} to ${binId(upper)}`;
}

/**
 * Presentation copy of an engine reason. Storage, memos and replay JSON keep the raw text; only the display rewrites
 * "bins -30349–-26497" (en dash or hyphen joined) as "bins −30349 to −26497", and "σ1h" as "1h volatility".
 */
export function prettyReason(reason: string) {
  return reason
    .replace(/bins (-?\d+)\s*[–-]\s*(-?\d+)/g, (_, lo: string, hi: string) => `bins ${binSpan(Number(lo), Number(hi))}`)
    .replace(/(^|[\s([])-(?=\d)/g, `$1${MINUS}`)
    .replace(/σ1h/g, "1h volatility");
}

const EVIDENCE_LABELS: Record<string, string> = {
  binStep: "Bin step",
  swapFeeRate: "Swap fee rate",
  lpFeeRate: "LP fee rate",
  poolTvlUsd: "Pool TVL",
  swapDepthUsd: "Swap depth",
  feeSource: "Fee source",
  lowerBinId: "Lower bin",
  upperBinId: "Upper bin",
  lowerPrice: "Lower price",
  upperPrice: "Upper price",
  halfWidthPct: "Range half-width",
  sigmaHourlyPct: "1h volatility",
  volSamples: "Volatility samples",
  densityFactor: "Liquidity density",
  closedHoursFactor: "Closed-hours factor",
  swapCostUsd: "Swap cost",
  swapCostBps: "Swap cost (bps)",
  liquidityEventsSupported: "Liquidity events",
  httpStatus: "HTTP status",
  pairClose: "Pair close",
  usdClose: "USD close",
  quoteUsd: "Quote token (USD)",
  volumeUsd: "1h volume",
  trailing24hVolumeUsd: "24h volume",
  change24hPct: "24h change",
  barRangePct: "Bar range",
  synthetic: "Carried bar",
  tradesInWindow: "Trades in window",
  sellSharePct: "Sell share",
  ticker: "Ticker",
  marketOpen: "Market open",
  session: "Session",
  regularClose: "Regular close",
  spreadPct: "Spread vs close",
  extendedClose: "Extended close",
  extendedSpreadPct: "Spread vs extended",
  windowHours: "Window",
  addUsd: "Liquidity added",
  removeUsd: "Liquidity removed",
  netOutflowPct: "Net outflow",
  reserveInUsd: "Pool reserves",
  inAmount: "Amount in",
  outAmount: "Amount out",
  priceImpactPct: "Price impact",
  estimatedCostBps: "Estimated cost",
  withinPolicy: "Within policy",
  impliedRouteDepthUsd: "Implied route depth",
};

/** "swapFeeRate" → "Swap fee rate"; unknown keys fall back to a split of the camelCase. */
export function evidenceLabel(key: string) {
  return EVIDENCE_LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()).replaceAll("_", " ");
}

/** Unit-aware display of one evidence value, keyed by its field name. */
export function evidenceValue(key: string, value: string | number | boolean | null) {
  if (value === null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") return value;
  if (key.endsWith("BinId")) return binId(value);
  if (key.endsWith("Rate")) return `${(value * 100).toLocaleString("en-US", { maximumSignificantDigits: 4 })}%`;
  if (key.endsWith("Bps")) return `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} bps`;
  if (key.endsWith("Pct")) return pct(value, { signed: key.startsWith("change") || key.includes("Spread") || key === "spreadPct" });
  if (key === "swapCostUsd" || key === "regularClose" || key === "extendedClose" || key === "usdClose") return usd(value);
  if (key.endsWith("Usd")) return Math.abs(value) >= 1000 ? usd(value, { whole: true }) : usd(value);
  if (key === "windowHours") return `${value} h`;
  if (key === "densityFactor" || key === "closedHoursFactor") return `${value.toFixed(3)}×`;
  if (key.endsWith("Price") || key === "pairClose") return price(value);
  return value.toLocaleString("en-US", { maximumFractionDigits: 6 });
}
