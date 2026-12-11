import type { MarketSessionState, PolicyConfig, PriceBar } from "../lib/types";
import { BASELINE_HALF_WIDTH_PCT, HOURS_PER_YEAR, clamp } from "./lp-math";

/** Horizon the range should survive at `rangeSigmaMultiplier` standard deviations. */
export const RANGE_HORIZON_HOURS = 96;
/** Fewer hourly returns than this and realized volatility is not trusted; the range falls back to the baseline band. */
export const MIN_VOLATILITY_SAMPLES = 12;

export interface RealizedVolatility {
  hourly: number;
  annualized: number;
  samples: number;
}

/** Log-return standard deviation of closes in the trailing window, normalized to one hour per return. */
export function computeRealizedVolatility(bars: readonly PriceBar[], lookbackHours: number): RealizedVolatility {
  const valid = bars.filter((bar) => Number.isFinite(bar.close) && bar.close > 0);
  if (valid.length < 2) return { hourly: 0, annualized: 0, samples: 0 };
  const since = valid[valid.length - 1].ts - lookbackHours * 3600;
  const window = valid.filter((bar) => bar.ts >= since);
  const returns: number[] = [];
  for (let i = 1; i < window.length; i++) {
    const hours = Math.max(1, (window[i].ts - window[i - 1].ts) / 3600);
    returns.push(Math.log(window[i].close / window[i - 1].close) / Math.sqrt(hours));
  }
  if (returns.length < 2) return { hourly: 0, annualized: 0, samples: returns.length };
  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
  const hourly = Math.sqrt(Math.max(0, variance));
  return { hourly, annualized: hourly * Math.sqrt(HOURS_PER_YEAR), samples: returns.length };
}

function binFactor(binStep: number) {
  if (!(binStep > 0)) throw new Error("Bin step must be positive");
  return 1 + binStep / 10_000;
}

/** Meteora stores prices per smallest unit: price × 10^(decimalsY − decimalsX). */
function lamportScale(decimalsX: number, decimalsY: number) {
  return 10 ** (decimalsY - decimalsX);
}

/** Signed number of bins between two prices. */
export function priceToBinOffset(price: number, referencePrice: number, binStep: number): number {
  return Math.log(price / referencePrice) / Math.log(binFactor(binStep));
}

/** Meteora bin id whose price is closest to `price` (a UI price of tokenX in tokenY). */
export function priceToBinId(price: number, binStep: number, decimalsX = 0, decimalsY = 0): number {
  return Math.round(Math.log(price * lamportScale(decimalsX, decimalsY)) / Math.log(binFactor(binStep)));
}

export function binIdToPrice(binId: number, binStep: number, decimalsX = 0, decimalsY = 0): number {
  return binFactor(binStep) ** binId / lamportScale(decimalsX, decimalsY);
}

export interface BinRange {
  lowerBinId: number;
  upperBinId: number;
  lowerPrice: number;
  upperPrice: number;
  binCount: number;
}

/** Snaps lower and upper distances outward to whole bins, keeping at least one bin on each side. */
export function snapRangeToBins(
  centerPrice: number, halfWidthPct: number, binStep: number, decimalsX = 0, decimalsY = 0, upperWidthPct = halfWidthPct,
): BinRange {
  if (!(centerPrice > 0)) throw new Error("Center price must be positive");
  const h = clamp(halfWidthPct, 0, 99) / 100;
  const up = clamp(upperWidthPct, 0, 99) / 100;
  const scale = lamportScale(decimalsX, decimalsY);
  const ln = Math.log(binFactor(binStep));
  const center = Math.round(Math.log(centerPrice * scale) / ln);
  const lowerBinId = Math.min(center - 1, Math.floor(Math.log(centerPrice * (1 - h) * scale) / ln));
  const upperBinId = Math.max(center + 1, Math.ceil(Math.log(centerPrice * (1 + up) * scale) / ln));
  return {
    lowerBinId,
    upperBinId,
    lowerPrice: binIdToPrice(lowerBinId, binStep, decimalsX, decimalsY),
    upperPrice: binIdToPrice(upperBinId, binStep, decimalsX, decimalsY),
    binCount: upperBinId - lowerBinId + 1,
  };
}

/**
 * Modest width adjustment for how deep the pool is relative to our capital: thin pools widen up to 1.25×,
 * deep pools tighten to 0.9×. Pools without TVL data get 1.
 */
export function liquidityDensityFactor(poolTvlUsd: number, capitalUsd: number): number {
  if (!(poolTvlUsd > 0) || !(capitalUsd > 0)) return 1;
  return clamp(1.15 - 0.15 * Math.log10(poolTvlUsd / capitalUsd), 0.9, 1.25);
}

/**
 * Weekday hours when the reference exchange is shut (pre, post, overnight, mid-week holiday) widen the range by
 * 1.8× just after the close, rising smoothly to 2.0× for the longest gap. Weekends park instead, so they are 1.
 */
export function closedHoursWidenFactor(session: MarketSessionState, tsMs: number, weekendGap: boolean): number {
  if (session.isOpen || weekendGap) return 1;
  const hoursToOpen = Math.max(0, (Date.parse(session.nextOpenIso) - tsMs) / 3_600_000);
  return 1.8 + 0.2 * clamp(hoursToOpen / 17.5, 0, 1);
}

export interface RangeTarget {
  halfWidthPct: number;
  volatility: RealizedVolatility;
  densityFactor: number;
  closedFactor: number;
  fallback: boolean;
}

export function targetHalfWidthPct(input: {
  bars: readonly PriceBar[];
  policy: PolicyConfig;
  poolTvlUsd: number;
  capitalUsd: number;
  closedFactor: number;
}): RangeTarget {
  const { policy } = input;
  const volatility = computeRealizedVolatility(input.bars, policy.volatilityLookbackHours);
  const fallback = volatility.samples < MIN_VOLATILITY_SAMPLES;
  const fromVol = policy.rangeSigmaMultiplier * volatility.hourly * Math.sqrt(RANGE_HORIZON_HOURS) * 100;
  const densityFactor = liquidityDensityFactor(input.poolTvlUsd, input.capitalUsd);
  const base = fallback ? BASELINE_HALF_WIDTH_PCT : clamp(fromVol * densityFactor, policy.minHalfWidthPct, policy.maxHalfWidthPct);
  return {
    halfWidthPct: clamp(base * input.closedFactor, policy.minHalfWidthPct, policy.maxHalfWidthPct),
    volatility, densityFactor, closedFactor: input.closedFactor, fallback,
  };
}
