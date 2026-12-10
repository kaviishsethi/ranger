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

export function humanize(code: string) {
  return code.replaceAll("_", " ");
}
