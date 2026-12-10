import fs from "node:fs";
import BN from "bn.js";
import { getBaseFeeNumerator } from "@meteora-ag/dlmm-pro-sdk";
import { describe, expect, it } from "vitest";
import {
  BASELINE_HALF_WIDTH_PCT, DLMM_PRO_FEE_DENOMINATOR, MAX_SLIPPAGE_BPS,
  amountsForLiquidity, concentrationFactor, decodeDlmmProBaseFee, dlmmProLpFeeRate, effectivePoolTvlUsd,
  estimateBarFeeUsd, holdInitialValueUsd, impermanentLossUsd, inRangeFraction, lpFeeRateFromMeteora, openPosition,
  positionAmounts, positionValueUsd, repositionCost, slippageBps,
} from "../src/engine/lp-math";
import {
  binIdToPrice, closedHoursWidenFactor, computeRealizedVolatility, liquidityDensityFactor, priceToBinId,
  priceToBinOffset, snapRangeToBins,
} from "../src/engine/volatility";
import { getUsMarketSession } from "../src/lib/market-hours";

const bars = (closes: number[], start = 1_780_000_000, step = 3600) =>
  closes.map((close, i) => ({ ts: start + i * step, open: close, high: close, low: close, close }));

describe("concentrated liquidity amounts", () => {
  const [pa, pb] = [90, 110];

  it("holds both tokens in range and one token outside it", () => {
    const inside = amountsForLiquidity(1000, 100, pa, pb);
    expect(inside.x).toBeGreaterThan(0);
    expect(inside.y).toBeGreaterThan(0);
    expect(amountsForLiquidity(1000, 50, pa, pb).y).toBe(0);
    expect(amountsForLiquidity(1000, 500, pa, pb).x).toBe(0);
  });

  it("is continuous at both edges", () => {
    const below = amountsForLiquidity(1000, pa - 1e-9, pa, pb);
    const atLower = amountsForLiquidity(1000, pa, pa, pb);
    const above = amountsForLiquidity(1000, pb + 1e-9, pa, pb);
    const atUpper = amountsForLiquidity(1000, pb, pa, pb);
    expect(below.x).toBeCloseTo(atLower.x, 9);
    expect(above.y).toBeCloseTo(atUpper.y, 9);
  });

  it("rejects an inverted range", () => {
    expect(() => amountsForLiquidity(1, 100, 110, 90)).toThrow();
  });

  it("solves liquidity so the entry value equals the capital exactly", () => {
    const position = openPosition(10_000, 1.33, 1.2, 1.45, 137.5);
    expect(positionValueUsd(position, 1.33, 137.5)).toBeCloseTo(10_000, 8);
    const { x, y } = positionAmounts(position, 1.33);
    expect(x).toBeCloseTo(position.x0, 12);
    expect(y).toBeCloseTo(position.y0, 12);
  });

  it("values a position marked at a new quote price with the clamped price", () => {
    const position = openPosition(10_000, 100, pa, pb, 1);
    const allY = positionAmounts(position, 200);
    expect(positionValueUsd(position, 200, 2)).toBeCloseTo(allY.y * 2, 9);
    expect(positionValueUsd(position, 300, 2)).toBeCloseTo(positionValueUsd(position, 200, 2), 9);
  });
});

describe("impermanent loss", () => {
  it("is zero at entry and negative for moves either way", () => {
    const position = openPosition(10_000, 100, 90, 110, 1);
    expect(impermanentLossUsd(position, 100, 1)).toBeCloseTo(0, 9);
    expect(impermanentLossUsd(position, 105, 1)).toBeLessThan(0);
    expect(impermanentLossUsd(position, 95, 1)).toBeLessThan(0);
  });

  it("matches the full-range closed form for a very wide range", () => {
    const position = openPosition(10_000, 100, 100 / 1e8, 100 * 1e8, 1);
    for (const ratio of [0.5, 1.5, 4]) {
      const hold = holdInitialValueUsd(position, 100 * ratio, 1);
      const expected = 2 * Math.sqrt(ratio) / (1 + ratio) - 1;
      expect(impermanentLossUsd(position, 100 * ratio, 1) / hold).toBeCloseTo(expected, 3);
    }
  });

  it("is larger for a tighter range at the same move", () => {
    const tight = openPosition(10_000, 100, 97, 103, 1);
    const wide = openPosition(10_000, 100, 80, 125, 1);
    expect(impermanentLossUsd(tight, 103, 1)).toBeLessThan(impermanentLossUsd(wide, 103, 1));
  });
});

describe("fee attribution", () => {
  const base = {
    low: 99, high: 101, volumeUsd: 5_000, lowerPrice: 90, upperPrice: 110, capitalUsd: 10_000,
    lpFeeRate: 0.0019, poolTvlUsd: 200_000, deadPool: false,
  };

  it("measures how much of a bar's path is in range", () => {
    expect(inRangeFraction(95, 105, 90, 110)).toBe(1);
    expect(inRangeFraction(100, 120, 90, 110)).toBeCloseTo(0.5, 12);
    expect(inRangeFraction(120, 130, 90, 110)).toBe(0);
    expect(inRangeFraction(100, 100, 90, 110)).toBe(1);
    expect(inRangeFraction(111, 111, 90, 110)).toBe(0);
  });

  it("bounds the concentration factor to [0.5, 2] around the 10% baseline", () => {
    expect(concentrationFactor(BASELINE_HALF_WIDTH_PCT)).toBe(1);
    expect(concentrationFactor(1)).toBe(2);
    expect(concentrationFactor(40)).toBe(0.5);
  });

  it("floors live-pool TVL at twice our capital but uses a dead pool's real TVL", () => {
    expect(effectivePoolTvlUsd(5_000, 10_000, false)).toBe(20_000);
    expect(effectivePoolTvlUsd(5_000, 10_000, true)).toBe(5_000);
  });

  it("nets the protocol share from the Meteora base fee", () => {
    expect(lpFeeRateFromMeteora(0.2, 5)).toBeCloseTo(0.0019, 12);
  });

  it("follows inRange × volume × lpFee × share and earns nothing out of range", () => {
    const fee = estimateBarFeeUsd(base);
    const share = 10_000 / 210_000 * fee.concentration;
    expect(fee.feeUsd).toBeCloseTo(5_000 * 0.0019 * share, 9);
    expect(estimateBarFeeUsd({ ...base, low: 120, high: 125 }).feeUsd).toBe(0);
    expect(estimateBarFeeUsd({ ...base, volumeUsd: 10_000 }).feeUsd).toBeCloseTo(2 * fee.feeUsd, 9);
  });

  it("scales linearly with volume, with no APR ceiling on a heavy hour", () => {
    const fee = estimateBarFeeUsd(base);
    const heavy = estimateBarFeeUsd({ ...base, volumeUsd: 5_000 * 1e6 });
    expect(heavy.feeUsd).toBeCloseTo(1e6 * fee.feeUsd, 3);
    // Far above what a 150% APR ceiling would have allowed for one hour on $10,000.
    expect(heavy.feeUsd).toBeGreaterThan(10_000 * 1.5 / 8_760);
  });

  it("never pays more than the bar's real volume × LP fee rate", () => {
    // A dead pool smaller than our capital: share saturates at 1, so fees equal the whole LP fee pot.
    const all = estimateBarFeeUsd({ ...base, poolTvlUsd: 100, deadPool: true, lowerPrice: 99.5, upperPrice: 100.5, low: 99.9, high: 100.1 });
    expect(all.share).toBe(1);
    expect(all.feeUsd).toBeCloseTo(5_000 * 0.0019, 12);
    for (const input of [
      base, { ...base, volumeUsd: 1e12 }, { ...base, poolTvlUsd: 0, deadPool: true },
      { ...base, lowerPrice: 99.9, upperPrice: 100.1 }, { ...base, capitalUsd: 1e9 },
    ]) {
      const fee = estimateBarFeeUsd(input);
      expect(fee.share).toBeLessThanOrEqual(1);
      expect(fee.feeUsd).toBeLessThanOrEqual(input.volumeUsd * input.lpFeeRate * (1 + 1e-12));
    }
  });
});

describe("DLMM Pro fee decoding", () => {
  const load = (address: string) =>
    JSON.parse(fs.readFileSync(`data/snapshots/v1/pools/${address}.json`, "utf8")).meteora.data.feeConfig.baseFee;

  it("decodes the fixed base fee as 100,000 / 1e9 = 1 bp", () => {
    const fee = decodeDlmmProBaseFee({ baseFeeMode: 0, data: [160, 134, 1, 0, ...new Array(27).fill(0)] });
    expect(fee.cliffFeeNumerator).toBe(100_000);
    expect(fee.steadyFeeRate).toBeCloseTo(0.0001, 12);
    expect(dlmmProLpFeeRate(fee.steadyFeeRate)).toBeCloseTo(0.00009, 12);
  });

  it.each([
    "FWzg1EHRPniBpHsNvWdZuatCUkEr5ErwHovdMni4qMaS",
    "54AtPn5pACV1b8Wb6B7ebkwV8A4RQS5Gos4ci6g9qD12",
  ])("matches the SDK's fully decayed base fee for %s", (address) => {
    const baseFee = load(address);
    const ours = decodeDlmmProBaseFee(baseFee);
    const sdk = getBaseFeeNumerator(baseFee, new BN(1_000_000_000), new BN(0), new BN(1), new BN(1)).toNumber();
    expect(Math.abs(ours.steadyFeeNumerator - sdk) / sdk).toBeLessThan(1e-3);
    expect(ours.steadyFeeRate).toBeCloseTo(sdk / DLMM_PRO_FEE_DENOMINATOR, 6);
  });

  it("refuses the market-cap scheduler instead of guessing", () => {
    expect(() => decodeDlmmProBaseFee({ baseFeeMode: 3, data: new Array(31).fill(0) })).toThrow(/not supported/);
  });
});

describe("swap costs", () => {
  const usdcVenue = { swapFeeRate: 0.002, depthUsd: 200_000, quoteConversionRate: 0 };

  it("charges a rebalance only for the tokenX delta", () => {
    const cost = repositionCost({ x: 10, y: 1000 }, { x: 15, y: 500 }, 100, 1, usdcVenue);
    expect(cost.tradeUsd).toBeCloseTo(500, 9);
    expect(cost.costUsd).toBeCloseTo(500 * (0.002 + slippageBps(500, 200_000) / 10_000), 9);
    expect(repositionCost({ x: 3, y: 4 }, { x: 3, y: 4 }, 100, 1, usdcVenue).costUsd).toBe(0);
  });

  it("converts a non-USD quote to and from USDC", () => {
    const venue = { ...usdcVenue, quoteConversionRate: 0.0005 };
    const entry = repositionCost({ x: 0, y: 0 }, { x: 2, y: 200 }, 100, 150, venue);
    const xLeg = 2 * 100 * 150;
    expect(entry.costUsd).toBeCloseTo(xLeg * (0.002 + slippageBps(xLeg, 200_000) / 10_000) + 400 * 150 * 0.0005, 6);
  });

  it("grows slippage with size and caps it", () => {
    expect(slippageBps(10_000, 1_000_000)).toBeLessThan(slippageBps(100_000, 1_000_000));
    expect(slippageBps(1e9, 1)).toBe(MAX_SLIPPAGE_BPS);
    expect(slippageBps(0, 1)).toBe(0);
  });
});

describe("realized volatility", () => {
  it("is zero for empty, single and constant series", () => {
    expect(computeRealizedVolatility([], 48)).toEqual({ hourly: 0, annualized: 0, samples: 0 });
    expect(computeRealizedVolatility(bars([5]), 48).hourly).toBe(0);
    expect(computeRealizedVolatility(bars(new Array(30).fill(7)), 48).hourly).toBe(0);
  });

  it("measures hourly log-return deviation and annualizes it", () => {
    const closes = Array.from({ length: 41 }, (_, i) => 100 * Math.exp((i % 2 ? 1 : -1) * 0.005));
    const vol = computeRealizedVolatility(bars(closes), 48);
    expect(vol.samples).toBe(40);
    expect(vol.hourly).toBeCloseTo(0.01 * Math.sqrt(40 / 39), 6);
    expect(vol.annualized).toBeCloseTo(vol.hourly * Math.sqrt(8760), 9);
  });

  it("only uses the lookback window and normalizes gaps to one hour", () => {
    const noisy = [100, 130, 90, 120, ...new Array(60).fill(100)];
    expect(computeRealizedVolatility(bars(noisy), 48).hourly).toBe(0);
    const gapped = [{ ts: 0, open: 1, high: 1, low: 1, close: 100 }, { ts: 4 * 3600, open: 1, high: 1, low: 1, close: 100 * Math.exp(0.02) },
      { ts: 5 * 3600, open: 1, high: 1, low: 1, close: 100 }];
    const vol = computeRealizedVolatility(gapped, 48);
    expect(vol.samples).toBe(2);
    expect(Number.isFinite(vol.hourly)).toBe(true);
  });
});

describe("Meteora bins", () => {
  it("round-trips prices to bin ids with token decimals", () => {
    const id = priceToBinId(59.38, 1, 9, 6);
    expect(id).toBe(Math.round(Math.log(59.38e-3) / Math.log(1.0001)));
    expect(Math.abs(binIdToPrice(id, 1, 9, 6) / 59.38 - 1)).toBeLessThan(0.0001);
  });

  it("counts signed bins between prices", () => {
    expect(priceToBinOffset(1.002 ** 10, 1, 20)).toBeCloseTo(10, 9);
    expect(priceToBinOffset(1, 1.002 ** 10, 20)).toBeCloseTo(-10, 9);
  });

  it("snaps a range outward to whole bins with at least one bin a side", () => {
    const range = snapRangeToBins(2.13, 6, 20, 8, 9);
    expect(range.lowerPrice).toBeLessThanOrEqual(2.13 * 0.94 * (1 + 1e-12));
    expect(range.upperPrice).toBeGreaterThanOrEqual(2.13 * 1.06 * (1 - 1e-12));
    expect(range.upperPrice / range.lowerPrice).toBeLessThan(1.06 / 0.94 * 1.002 ** 2 + 1e-9);
    expect(range.binCount).toBe(range.upperBinId - range.lowerBinId + 1);
    const tiny = snapRangeToBins(100, 0, 80);
    expect(tiny.upperBinId - tiny.lowerBinId).toBeGreaterThanOrEqual(2);
  });

  it("scales width modestly with pool depth", () => {
    expect(liquidityDensityFactor(0, 10_000)).toBe(1);
    expect(liquidityDensityFactor(1_000, 10_000)).toBeGreaterThan(1);
    expect(liquidityDensityFactor(100_000_000, 10_000)).toBe(0.9);
    expect(liquidityDensityFactor(1, 10_000)).toBe(1.25);
  });

  it("widens 1.8×–2.0× on weekday closed hours and not on weekends", () => {
    const afterClose = Date.parse("2026-02-04T21:00:00Z");
    const overnight = Date.parse("2026-02-05T07:00:00Z");
    const atClose = closedHoursWidenFactor(getUsMarketSession(afterClose), afterClose, false);
    const late = closedHoursWidenFactor(getUsMarketSession(overnight), overnight, false);
    expect(atClose).toBeGreaterThan(late);
    expect(atClose).toBeLessThanOrEqual(2);
    expect(late).toBeGreaterThanOrEqual(1.8);
    expect(closedHoursWidenFactor(getUsMarketSession(afterClose), afterClose, true)).toBe(1);
    const open = Date.parse("2026-02-04T16:00:00Z");
    expect(closedHoursWidenFactor(getUsMarketSession(open), open, false)).toBe(1);
  });
});
