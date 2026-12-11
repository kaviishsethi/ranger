import type { MarketFrame, PairBar, StrategyBlueprint } from "../lib/types";
import { freshEquityPrint } from "./equity-strategy";

const HOUR = 3600;

// Both readers timestamp a candle at its start. Empty exchange intervals may be
// present with zero volume even when they weren't filled in by our own reader.
function observed(frame: MarketFrame, hoursAgo: number): PairBar | undefined {
  const bar = frame.history.at(-1 - hoursAgo);
  if (bar && bar.ts === frame.ts - (hoursAgo + 1) * HOUR && !bar.synthetic &&
      bar.volumeUsd > 0 && bar.close > 0 && Number.isFinite(bar.close)) return bar;
}

export function recovered(frame: MarketFrame) {
  const first = observed(frame, 2);
  const middle = observed(frame, 1);
  const last = observed(frame, 0);
  return !!(first && middle && last && first.close < middle.close && middle.close < last.close);
}

/** Lean the band toward continuation or reversal of the trailing pair return.
 * Keep the far edge at the volatility target and pull in only the near edge. */
export function rangeWidths(frame: MarketFrame, rule: StrategyBlueprint["range"], width: number, floor: number, ceiling: number) {
  if (rule === "reference") {
    const regular = freshEquityPrint(frame, "regular");
    if (!regular || !observed(frame, 0)) return { down: width, up: width };
    // Convert USD per share to quote units per token, including SOL-quoted pools.
    const fair = regular.close / frame.bar.quoteUsd;
    const shift = 100 * (fair / frame.bar.close - 1);
    const bound = (side: number) => Math.min(ceiling, Math.max(floor, side));
    return { down: bound(width - shift), up: bound(width + shift) };
  }
  const today = observed(frame, 0);
  const yesterday = observed(frame, 24);
  const move = today && yesterday ? Math.sign(today.close - yesterday.close) : 0;
  const direction = rule === "centered" ? 0 : rule === "trend" ? move : -move;
  const near = Math.max(floor, width / 2);
  return { down: direction > 0 ? near : width, up: direction < 0 ? near : width };
}

// DLMM Pro may have no on-chain last-update timestamp. In that case use the
// price history against the observed band, never a fabricated opening time.
export function confirmedBreak(frame: MarketFrame, updatedAt: number | null, lower: number, upper: number) {
  const previous = observed(frame, 1);
  const current = observed(frame, 0);
  return !!(previous && current && (updatedAt === null || previous.ts >= updatedAt) &&
    ((previous.close < lower && current.close < lower) || (previous.close > upper && current.close > upper)));
}
