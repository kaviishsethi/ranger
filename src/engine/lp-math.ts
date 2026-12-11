// Concentrated-liquidity accounting in pair-price space: P is the price of tokenX in tokenY.
// A Meteora DLMM position spread uniformly over bins approximates a Uniswap-v3-style range, which this models exactly.

export const HOURS_PER_YEAR = 8_760;
/** Range half-width that earns a "fair" share of fees (concentration factor 1). */
export const BASELINE_HALF_WIDTH_PCT = 10;
export const MAX_SLIPPAGE_BPS = 1_000;
export const DLMM_PRO_FEE_DENOMINATOR = 1_000_000_000;
/** `MM_PROTOCOL_FEE_BPS` in @meteora-ag/dlmm-pro-sdk 0.1.4: the protocol keeps 10% of market-maker fees. */
export const DLMM_PRO_MM_PROTOCOL_FEE_BPS = 1_000;

export interface TokenAmounts {
  x: number;
  y: number;
}

export interface ClPosition {
  liquidity: number;
  lowerPrice: number;
  upperPrice: number;
  entryPrice: number;
  entryQuoteUsd: number;
  entryValueUsd: number;
  // Tokens deposited at entry: the "hold" leg for impermanent loss.
  x0: number;
  y0: number;
}

function assertRange(lowerPrice: number, upperPrice: number) {
  if (!(lowerPrice > 0 && upperPrice > lowerPrice && Number.isFinite(upperPrice))) {
    throw new Error(`Invalid price range [${lowerPrice}, ${upperPrice}]`);
  }
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Token amounts held by liquidity L at price P; P is clamped to the range, so out-of-range is single-sided. */
export function amountsForLiquidity(
  liquidity: number, price: number, lowerPrice: number, upperPrice: number,
): TokenAmounts {
  assertRange(lowerPrice, upperPrice);
  const sa = Math.sqrt(lowerPrice);
  const sb = Math.sqrt(upperPrice);
  const sp = Math.sqrt(clamp(price, lowerPrice, upperPrice));
  return { x: liquidity * (1 / sp - 1 / sb), y: liquidity * (sp - sa) };
}

/** Liquidity whose holdings are worth `valueInY` (tokenY units) at price P. */
export function liquidityForValue(valueInY: number, price: number, lowerPrice: number, upperPrice: number): number {
  if (!(price > 0) || !(valueInY >= 0)) throw new Error("Price must be positive and value non-negative");
  const unit = amountsForLiquidity(1, price, lowerPrice, upperPrice);
  return valueInY / (unit.x * price + unit.y);
}

export function openPosition(
  capitalUsd: number, price: number, lowerPrice: number, upperPrice: number, quoteUsd: number,
): ClPosition {
  if (!(quoteUsd > 0)) throw new Error("Quote price in USD must be positive");
  const liquidity = liquidityForValue(capitalUsd / quoteUsd, price, lowerPrice, upperPrice);
  const { x, y } = amountsForLiquidity(liquidity, price, lowerPrice, upperPrice);
  return {
    liquidity, lowerPrice, upperPrice, entryPrice: price, entryQuoteUsd: quoteUsd, entryValueUsd: capitalUsd, x0: x, y0: y,
  };
}

export function positionAmounts(position: ClPosition, price: number): TokenAmounts {
  return amountsForLiquidity(position.liquidity, price, position.lowerPrice, position.upperPrice);
}

export function valueUsd({ x, y }: TokenAmounts, price: number, quoteUsd: number): number {
  return (x * price + y) * quoteUsd;
}

export function positionValueUsd(position: ClPosition, price: number, quoteUsd: number): number {
  return valueUsd(positionAmounts(position, price), price, quoteUsd);
}

export function holdInitialValueUsd(position: ClPosition, price: number, quoteUsd: number): number {
  return valueUsd({ x: position.x0, y: position.y0 }, price, quoteUsd);
}

/** LP value minus the value of simply holding the tokens deposited at entry (≤ 0 for a CL position). */
export function impermanentLossUsd(position: ClPosition, price: number, quoteUsd: number): number {
  return positionValueUsd(position, price, quoteUsd) - holdInitialValueUsd(position, price, quoteUsd);
}

export function isInRange(position: Pick<ClPosition, "lowerPrice" | "upperPrice">, price: number): boolean {
  return price >= position.lowerPrice && price <= position.upperPrice;
}

/** Share of a bar's [low, high] path that lies inside [lower, upper]. */
export function inRangeFraction(low: number, high: number, lowerPrice: number, upperPrice: number): number {
  if (!(high > low)) return low >= lowerPrice && low <= upperPrice ? 1 : 0;
  return Math.max(0, Math.min(high, upperPrice) - Math.max(low, lowerPrice)) / (high - low);
}

export function halfWidthPctOf(lowerPrice: number, upperPrice: number): number {
  return (upperPrice - lowerPrice) / (upperPrice + lowerPrice) * 100;
}

export function concentrationFactor(halfWidthPct: number): number {
  return clamp(BASELINE_HALF_WIDTH_PCT / Math.max(halfWidthPct, 1e-9), 0.5, 2);
}

/** Pool TVL our capital competes with. Live pools are floored at 2× our capital; dead pools use their real TVL. */
export function effectivePoolTvlUsd(poolTvlUsd: number, capitalUsd: number, deadPool: boolean): number {
  return deadPool ? Math.max(poolTvlUsd, 0) : Math.max(poolTvlUsd, capitalUsd * 2);
}

export function lpFeeRateFromMeteora(baseFeePct: number, protocolFeePct: number): number {
  return baseFeePct / 100 * (1 - protocolFeePct / 100);
}

export interface BarFeeInput {
  low: number;
  high: number;
  volumeUsd: number;
  lowerPrice: number;
  upperPrice: number;
  capitalUsd: number;
  lpFeeRate: number;
  poolTvlUsd: number;
  deadPool: boolean;
}

export interface BarFee {
  feeUsd: number;
  inRangeFraction: number;
  share: number;
  concentration: number;
}

/**
 * feeUsd = inRangeFraction × volume × lpFeeRate × share, where share = min(1, capital / (effectiveTvl + capital) ×
 * concentrationFactor). Share ≤ 1 is the conservation bound: a bar never pays more than the LP fees its real volume
 * generated. There is no APR ceiling, so a volatile hour's volume offsets that hour's impermanent loss in full.
 */
export function estimateBarFeeUsd(input: BarFeeInput): BarFee {
  const fraction = inRangeFraction(input.low, input.high, input.lowerPrice, input.upperPrice);
  const concentration = concentrationFactor(halfWidthPctOf(input.lowerPrice, input.upperPrice));
  const tvl = effectivePoolTvlUsd(input.poolTvlUsd, input.capitalUsd, input.deadPool);
  const share = input.capitalUsd > 0 ? Math.min(1, input.capitalUsd / (tvl + input.capitalUsd) * concentration) : 0;
  return {
    feeUsd: fraction * Math.max(0, input.volumeUsd) * input.lpFeeRate * share,
    inRangeFraction: fraction,
    share,
    concentration,
  };
}

export interface DlmmProBaseFee {
  mode: number;
  cliffFeeNumerator: number;
  // Fee numerator once any scheduler has fully decayed (all replay candles are hours after activation).
  steadyFeeNumerator: number;
  steadyFeeRate: number;
  numberOfPeriod: number;
}

function readU64Le(bytes: readonly number[], offset: number): number {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) + BigInt(bytes[offset + i] ?? 0);
  return Number(value);
}

/** Decodes a DLMM Pro `feeConfig.baseFee` exactly as @meteora-ag/dlmm-pro-sdk 0.1.4 lays it out. */
export function decodeDlmmProBaseFee(baseFee: { baseFeeMode: number; data: readonly number[] }): DlmmProBaseFee {
  const { baseFeeMode: mode, data } = baseFee;
  const cliff = readU64Le(data, 0);
  if (mode === 0) {
    return { mode, cliffFeeNumerator: cliff, steadyFeeNumerator: cliff, steadyFeeRate: cliff / DLMM_PRO_FEE_DENOMINATOR, numberOfPeriod: 0 };
  }
  if (mode === 1 || mode === 2) {
    const reduction = readU64Le(data, 16);
    const periods = (data[24] ?? 0) + ((data[25] ?? 0) << 8);
    const steady = mode === 1 ? cliff - reduction * periods : cliff * (1 - reduction / 10_000) ** periods;
    return {
      mode, cliffFeeNumerator: cliff, steadyFeeNumerator: steady,
      steadyFeeRate: steady / DLMM_PRO_FEE_DENOMINATOR, numberOfPeriod: periods,
    };
  }
  throw new Error(`DLMM Pro base fee mode ${mode} (market-cap scheduler) is not supported by the replay`);
}

export function dlmmProLpFeeRate(steadyFeeRate: number): number {
  return steadyFeeRate * (1 - DLMM_PRO_MM_PROTOCOL_FEE_BPS / 10_000);
}

/**
 * Share of a pool's TVL assumed to sit within ±POOL_LIQUIDITY_BAND of the active price. Concentrated liquidity
 * makes price impact roughly this many times smaller than a full-range pool of the same TVL.
 */
export const POOL_LIQUIDITY_BAND = 0.1;

/** Depth a swap trades against: the deeper of this pool and the best tracked venue for tokenX, plus one average hour of volume. */
export function swapDepthUsd(poolTvlUsd: number, trailing24hVolumeUsd: number, routeDepthUsd = 0): number {
  return Math.max(0, poolTvlUsd, routeDepthUsd) + Math.max(0, trailing24hVolumeUsd) / 24;
}

/** Average execution slippage for a trade against concentrated depth, capped at MAX_SLIPPAGE_BPS. */
export function slippageBps(tradeUsd: number, depthUsd: number): number {
  if (!(tradeUsd > 0)) return 0;
  return Math.min(MAX_SLIPPAGE_BPS, 10_000 * POOL_LIQUIDITY_BAND * tradeUsd / Math.max(depthUsd, 1));
}

export interface SwapCost {
  tradeUsd: number;
  slippageBps: number;
  costUsd: number;
}

export function swapLegCost(tradeUsd: number, swapFeeRate: number, depthUsd: number): SwapCost {
  const trade = Math.abs(tradeUsd);
  const slip = slippageBps(trade, depthUsd);
  return { tradeUsd: trade, slippageBps: slip, costUsd: trade * (swapFeeRate + slip / 10_000) };
}

export interface SwapVenue {
  swapFeeRate: number;
  depthUsd: number;
  // Cost of converting the quote token to or from USDC; 0 when the quote is USDC.
  quoteConversionRate: number;
}

/**
 * Cost of moving inventory `from` → `to` (token amounts; any shortfall or surplus settles in USDC).
 * The tokenX delta (|x_to − x_from| × P × quoteUsd) swaps through the pool at its fee plus slippage; whatever
 * tokenY is then missing or left over converts to or from USDC at the quote conversion rate.
 * A rebalance inside the pair is therefore just the tokenX leg.
 */
export function repositionCost(
  from: TokenAmounts, to: TokenAmounts, price: number, quoteUsd: number, venue: SwapVenue,
): SwapCost {
  const dx = to.x - from.x;
  const xLeg = swapLegCost(dx * price * quoteUsd, venue.swapFeeRate, venue.depthUsd);
  const yResidualUsd = Math.abs(to.y - (from.y - dx * price)) * quoteUsd;
  return {
    tradeUsd: xLeg.tradeUsd + (venue.quoteConversionRate > 0 ? yResidualUsd : 0),
    slippageBps: xLeg.slippageBps,
    costUsd: xLeg.costUsd + yResidualUsd * venue.quoteConversionRate,
  };
}

export function fullExitCostBps(tokens: TokenAmounts, price: number, quoteUsd: number, venue: SwapVenue): number {
  const value = valueUsd(tokens, price, quoteUsd);
  return value > 0 ? 10_000 * repositionCost(tokens, { x: 0, y: 0 }, price, quoteUsd, venue).costUsd / value : 0;
}
