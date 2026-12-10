import { describe, expect, it } from "vitest";
import {
  type AgentState, type ManagedPosition, agentEquityUsd, createAgentState, evaluatePositionStep, stockMarketRule,
} from "../src/engine/agent";
import { openPosition } from "../src/engine/lp-math";
import { DEFAULT_POLICY, validateLiveEligibility } from "../src/engine/policy";
import { evaluateSignals } from "../src/engine/signals";
import { getPoolByAddress } from "../src/lib/pools";
import type { MarketFrame, PairBar, PolicyConfig, PoolDescriptor } from "../src/lib/types";

const policy: PolicyConfig = { ...DEFAULT_POLICY };
const hour = 3600;
const sec = (iso: string) => Date.parse(iso) / 1000;
const pool = (address: string) => getPoolByAddress(address) as PoolDescriptor;
const SOL_USDC = pool("HTvjzsfX3yU6BUodCjZ5vZkUrAxMDTrBs3CJaq43ashR");
const NVDAX_USDC = pool("8Xx3VeN92DsZksHs2nXMiJUcR5JBofqmbXqacoeUTj2g");
const PRO = pool("FWzg1EHRPniBpHsNvWdZuatCUkEr5ErwHovdMni4qMaS");
const src = (endpoint: string) => ({ endpoint, fetchedAt: "2026-12-10T19:54:27.000Z" });

/** Hourly bars ending so that the last bar closes at `decisionTs`. */
function path(decisionTs: number, closes: readonly number[], volumeUsd: number | readonly number[] = 50_000): PairBar[] {
  const start = decisionTs - closes.length * hour;
  return closes.map((close, i) => ({
    ts: start + i * hour, open: close, high: close * 1.001, low: close * 0.999, close,
    volumeUsd: typeof volumeUsd === "number" ? volumeUsd : volumeUsd[i], quoteUsd: 1, usdClose: close, synthetic: false,
  }));
}

function frame(p: PoolDescriptor, bars: PairBar[], extra: Partial<MarketFrame> = {}): MarketFrame {
  const bar = bars[bars.length - 1];
  return {
    pool: p, mode: "replay", ts: bar.ts + hour, bar, history: bars.slice(-96), poolTvlUsd: 2_000_000,
    fees: { swapFeeRate: 0.0001, lpFeeRate: 0.000095, quoteConversionRate: 0, binStep: 1, detail: "test" },
    liquidityEvents: { supported: false, status: 400, events: [], ...src("https://pro-api.coingecko.com/liquidity_events") },
    trades: [], insights: [],
    equity: p.equityTicker ? {
      ticker: p.equityTicker, ...src("https://query1.finance.yahoo.com/v8/finance/chart/NVDA"),
      lastRegularClose: { ts: bar.ts - hour, open: bar.usdClose, high: bar.usdClose, low: bar.usdClose, close: bar.usdClose, session: "regular" },
      latestExtended: null,
    } : undefined,
    sources: {
      ohlcv: src("https://pro-api.coingecko.com/ohlcv/hour"), meteora: src("https://dlmm.datapi.meteora.ag/pools/x"),
      trades: src("https://pro-api.coingecko.com/trades"),
    },
    ...extra,
  };
}

/** Steps the engine over consecutive decision times, extending one price path. */
function run(p: PoolDescriptor, state: AgentState, firstDecision: number, closes: number[], history = 30, volume = 50_000) {
  const all = path(firstDecision + (closes.length - 1) * hour, [...new Array(history).fill(closes[0]), ...closes], volume);
  const steps = [];
  for (let i = 0; i < closes.length; i++) {
    const step = evaluatePositionStep(state, frame(p, all.slice(0, history + i + 1)), policy);
    state = step.nextState;
    steps.push(step);
  }
  return { state, steps };
}

describe("policy", () => {
  it("ships the owner's default limits with tokenized stocks enabled", () => {
    expect(DEFAULT_POLICY.allowedPoolAddresses).toHaveLength(11);
    expect(DEFAULT_POLICY).toMatchObject({
      maxCapitalPerPoolUsd: 10_000, minRebalanceIntervalSec: 43_200, maxSwapCostBps: 50, volatilityLookbackHours: 48,
      rangeSigmaMultiplier: 2, minHalfWidthPct: 4, maxHalfWidthPct: 25, allowTokenizedStocksLive: true,
      preCloseParkMinutes: 60, reopenSettleMinutes: 30, maxClosedSpreadPct: 2.5, maxSourceDisagreementPct: 8,
      maxLiquidityOutflowPct: 15, minDailyVolumeUsd: 500,
    });
    expect(Object.isFrozen(DEFAULT_POLICY)).toBe(true);
  });

  it("lets the owner disable live stock eligibility while keeping replay and simulation available", () => {
    const stockDisabled = { ...policy, allowTokenizedStocksLive: false };
    expect(validateLiveEligibility(NVDAX_USDC, "live", policy).allowed).toBe(true);
    expect(validateLiveEligibility(NVDAX_USDC, "live", stockDisabled)).toMatchObject({
      allowed: false, code: "tokenized_stock_live_locked",
      reason: "Tokenized-stock live execution is disabled in owner policy (allowTokenizedStocksLive=false).",
    });
    expect(validateLiveEligibility(NVDAX_USDC, "replay", stockDisabled).allowed).toBe(true);
    expect(validateLiveEligibility(NVDAX_USDC, "simulate", stockDisabled).allowed).toBe(true);
    expect(validateLiveEligibility(SOL_USDC, "live", stockDisabled).allowed).toBe(true);
    expect(validateLiveEligibility(SOL_USDC, "live", { ...policy, allowedPoolAddresses: [] }).code).toBe("pool_not_allowed");
  });

  it("opens an eligible stock pool in live mode and skips it when the owner disables stock execution", () => {
    const bars = path(sec("2026-02-04T16:00:00Z"), new Array(30).fill(100));
    const live = frame(NVDAX_USDC, bars, { mode: "live" });
    const funded = createAgentState(NVDAX_USDC.address, 0, { x: 50, y: 5_000 });
    const opened = evaluatePositionStep(funded, live, policy);
    expect(opened.action.kind).toBe("open");
    expect(opened.nextState.position).not.toBeNull();
    const skipped = evaluatePositionStep(funded, live, { ...policy, allowTokenizedStocksLive: false });
    expect(skipped.action.kind).toBe("skip_policy");
    expect(skipped.receipt?.reason).toContain("allowTokenizedStocksLive=false");
    expect(skipped.nextState.position).toBeNull();
    expect(skipped.nextState.ledger.swapCostsUsd).toBe(0);
  });
});

describe("crypto range management", () => {
  const t0 = sec("2026-03-02T00:00:00Z");

  it("opens with a receipt that carries endpoints, numbers and a memo", () => {
    const { steps } = run(SOL_USDC, createAgentState(SOL_USDC.address, 10_000), t0, [100]);
    const receipt = steps[0].receipt;
    expect(steps[0].action.kind).toBe("open");
    expect(receipt?.memo).toMatch(/^stillwatch\|v1\|HTvjzsfX\|open\|\d+\|-?\d+:-?\d+\|open$/);
    const labels = receipt?.evidence.map((item) => item.label);
    expect(labels).toEqual(expect.arrayContaining(["pool_config_and_plan", "liquidity_events", "ohlcv_hour"]));
    const liquidity = receipt?.evidence.find((item) => item.label === "liquidity_events");
    expect(liquidity?.values).toEqual({ liquidityEventsSupported: false, httpStatus: 400 });
    expect(receipt?.evidence.every((item) => item.endpoint.startsWith("https://"))).toBe(true);
    // Swap cost is the only loss at entry.
    expect(steps[0].marks.equityUsd).toBeCloseTo(10_000 - steps[0].nextState.ledger.swapCostsUsd, 6);
  });

  it("opens from a 50/50 token endowment without a USDC entry swap", () => {
    const endowment = { x: 50, y: 5_000 };
    const funded = run(SOL_USDC, createAgentState(SOL_USDC.address, 0, endowment), t0, [100]).steps[0];
    const fromCash = run(SOL_USDC, createAgentState(SOL_USDC.address, 10_000), t0, [100]).steps[0];
    expect(funded.action.kind).toBe("open");
    expect(funded.nextState.cashUsd).toBe(0);
    expect(funded.nextState.idle).toBeNull();
    const cost = funded.nextState.ledger.swapCostsUsd;
    expect(cost).toBeGreaterThan(0);
    expect(cost).toBeLessThan(0.05 * fromCash.nextState.ledger.swapCostsUsd);
    expect(funded.marks.equityUsd).toBeCloseTo(10_000 - cost, 6);
  });

  it("enters a high-fee pool from the endowment where a USDC entry breaches the cost cap", () => {
    const bars = path(t0, new Array(30).fill(100));
    const pricey = frame(SOL_USDC, bars, { fees: { ...frame(SOL_USDC, bars).fees, swapFeeRate: 0.01, quoteConversionRate: 0.0005 } });
    expect(evaluatePositionStep(createAgentState(SOL_USDC.address, 10_000), pricey, policy).action.kind).toBe("skip_policy");
    const step = evaluatePositionStep(createAgentState(SOL_USDC.address, 0, { x: 50, y: 5_000 }), pricey, policy);
    expect(step.action.kind).toBe("open");
    expect(step.nextState.ledger.swapCostsUsd).toBeLessThan(10_000 * 5 / 10_000);
  });

  it("never recenters inside the range or within 0.5% of it, then recenters after the 12h cooldown", () => {
    const { steps } = run(SOL_USDC, createAgentState(SOL_USDC.address, 10_000), t0,
      [100, 100, 104.3, 106, ...new Array(10).fill(106)]);
    const opened = steps[0].nextState.position!;
    // ±4% minimum half-width: 104.3 is past the upper edge but inside the 0.5% hysteresis band.
    expect(opened.upperPrice).toBeLessThan(104.3);
    expect(104.3).toBeLessThan(opened.upperPrice * 1.005);
    const kinds = steps.map((s) => s.action.kind);
    expect(kinds).toEqual(["open", "hold", "hold", "skip_policy", ...new Array(8).fill("hold"), "recenter", "hold"]);
    expect(steps[1].receipt).toBeNull();
    expect(steps[2].receipt).toBeNull();
    expect(steps[3].receipt?.reason).toMatch(/by more than 0\.5%.*cooldown 12h/);
    const recenter = steps[12];
    expect(recenter.receipt?.memo).toMatch(/\|out_of_range$/);
    const position = recenter.nextState.position;
    expect(position && position.lowerPrice < 106 && position.upperPrice > 106).toBe(true);
    const cost = recenter.nextState.ledger.swapCostsUsd - steps[11].nextState.ledger.swapCostsUsd;
    expect(cost).toBeGreaterThan(0);
    expect(recenter.marks.equityUsd).toBeCloseTo(recenter.marks.preActionEquityUsd - cost, 6);
  });

  it("refuses discretionary swaps above the cost cap", () => {
    const bars = path(t0, new Array(30).fill(100));
    const thin = frame(SOL_USDC, bars, { poolTvlUsd: 1_000, fees: { ...frame(SOL_USDC, bars).fees, swapFeeRate: 0.01 } });
    const step = evaluatePositionStep(createAgentState(SOL_USDC.address, 10_000), thin, policy);
    expect(step.action.kind).toBe("skip_policy");
    expect(step.receipt?.reason).toMatch(/bps .*cap 50 bps/);
    expect(step.nextState.cashUsd).toBe(10_000);
  });

  it("exits on a volume drought, stays out while it lasts and re-enters after recovery", () => {
    const decisions = 60;
    const volume = Array.from({ length: 30 + decisions }, (_, i) => (i >= 35 && i < 70 ? 0 : 5_000));
    const all = path(t0 + (decisions - 1) * hour, new Array(30 + decisions).fill(100), volume);
    let state = createAgentState(SOL_USDC.address, 10_000);
    const kinds: string[] = [];
    for (let i = 0; i < decisions; i++) {
      const step = evaluatePositionStep(state, frame(SOL_USDC, all.slice(0, 31 + i)), policy);
      state = step.nextState;
      kinds.push(step.action.kind);
    }
    const exit = kinds.indexOf("exit_danger");
    const reopen = kinds.lastIndexOf("open");
    expect(exit).toBeGreaterThan(0);
    expect(reopen).toBeGreaterThan(exit);
    expect(kinds.slice(exit + 1, reopen).every((kind) => kind === "hold")).toBe(true);
    expect(state.status).toBe("active");
  });

  it("is pure and deterministic", () => {
    const initial = createAgentState(SOL_USDC.address, 10_000);
    const snapshot = JSON.stringify(initial);
    const a = run(SOL_USDC, initial, t0, [100, 103, 97, 104, 101]);
    const b = run(SOL_USDC, initial, t0, [100, 103, 97, 104, 101]);
    expect(JSON.stringify(initial)).toBe(snapshot);
    expect(JSON.stringify(a.steps)).toBe(JSON.stringify(b.steps));
  });
});

describe("danger signals", () => {
  const t0 = sec("2026-12-07T12:00:00Z");

  it("exits a DLMM Pro pool to USDC on a large liquidity outflow", () => {
    const bars = path(t0, new Array(30).fill(100));
    const opened = evaluatePositionStep(createAgentState(PRO.address, 10_000), frame(PRO, bars), policy).nextState;
    const next = path(t0 + hour, new Array(31).fill(100));
    const outflow = frame(PRO, next, {
      poolTvlUsd: 1_000_000,
      liquidityEvents: {
        supported: true, status: 200, ...src("https://pro-api.coingecko.com/liquidity_events"),
        events: [{ txHash: "t", blockNumber: 1, ts: t0 + 600, kind: "remove", volumeUsd: 300_000, baseAmount: 1, quoteAmount: 1, fromAddress: "a" }],
      },
    });
    const step = evaluatePositionStep(opened, outflow, policy);
    expect(step.action.kind).toBe("exit_danger");
    expect(step.receipt?.reason).toMatch(/to USDC/);
    expect(step.receipt?.reason).toMatch(/23\.1% of pool, limit 15%/);
    expect(step.nextState.position).toBeNull();
    expect(step.nextState.cashUsd).toBeGreaterThan(9_900);
  });

  it("flags a wick shock and a drawdown into thin volume", () => {
    const closes = [...new Array(40).fill(1), ...new Array(9).fill(0.7)];
    const volume = closes.map((_, i) => (i < 25 ? 2_000 : 100));
    const bars = path(t0, closes, volume);
    bars[bars.length - 1] = { ...bars[bars.length - 1], high: 0.95, low: 0.6 };
    const kinds = evaluateSignals(frame(SOL_USDC, bars), policy).dangers.map((d) => d.kind);
    expect(kinds).toEqual(expect.arrayContaining(["wick_shock", "drawdown_illiquid"]));
  });

  it("does not raise drought before a full day of history exists", () => {
    const signals = evaluateSignals(frame(SOL_USDC, path(t0, [1, 1, 1], 0)), policy);
    expect(signals.metadata.trailing24hVolumeUsd).toBeNull();
    expect(signals.dangers).toHaveLength(0);
  });
});

describe("tokenized-stock market hours", () => {
  it("classifies the session for a decision time", () => {
    expect(stockMarketRule(Date.parse("2026-02-04T20:00:00Z"), policy).rule).toBe("pre_close");
    expect(stockMarketRule(Date.parse("2026-02-06T20:00:00Z"), policy).rule).toBe("park");
    expect(stockMarketRule(Date.parse("2026-02-07T18:00:00Z"), policy).rule).toBe("park");
    expect(stockMarketRule(Date.parse("2026-02-09T14:00:00Z"), policy).rule).toBe("park");
    expect(stockMarketRule(Date.parse("2026-02-09T14:45:00Z"), policy).rule).toBe("settling");
    expect(stockMarketRule(Date.parse("2026-02-09T15:00:00Z"), policy).rule).toBe("open");
    expect(stockMarketRule(Date.parse("2026-02-05T03:00:00Z"), policy).rule).toBe("closed_weekday");
    // Good Friday 2026: the Thursday close starts the long weekend.
    expect(stockMarketRule(Date.parse("2026-04-02T19:00:00Z"), policy).rule).toBe("park");
  });

  it("parks before the Friday close and re-enters 30 minutes after Monday's open", () => {
    const open = sec("2026-02-06T16:00:00Z");
    const fridayToMonday = (sec("2026-02-09T15:00:00Z") - open) / hour + 1;
    const { steps } = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), open, new Array(fridayToMonday).fill(150));
    const at = (iso: string) => steps[(sec(iso) - open) / hour];
    expect(at("2026-02-06T16:00:00Z").action.kind).toBe("open");
    const park = at("2026-02-06T20:00:00Z");
    expect(park.action.kind).toBe("park_weekend");
    expect(park.receipt?.reason).toMatch(/weekend gap/);
    expect(park.nextState.ledger.swapCostsUsd).toBe(at("2026-02-06T19:00:00Z").nextState.ledger.swapCostsUsd);
    expect(park.nextState.idle).not.toBeNull();
    expect(at("2026-02-08T12:00:00Z").action.kind).toBe("hold");
    expect(at("2026-02-09T14:00:00Z").action.kind).toBe("hold");
    expect(at("2026-02-09T15:00:00Z").action.kind).toBe("reenter_open");
    expect(at("2026-02-09T15:00:00Z").nextState.idle).toBeNull();
  });

  it("widens before a Monday–Thursday close", () => {
    const { steps } = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), sec("2026-02-04T16:00:00Z"),
      new Array(5).fill(150), 60);
    expect(steps[0].action.kind).toBe("open");
    const widen = steps[4];
    expect(widen.action.kind).toBe("widen_pre_close");
    const before = steps[3].nextState.position!;
    const after = widen.nextState.position!;
    expect(after.upperPrice / after.lowerPrice).toBeGreaterThan(before.upperPrice / before.lowerPrice);
    expect(after.widened).toBe(true);
  });

  it("keeps the closed-hours range through the next open instead of a daily widen/narrow round trip", () => {
    const start = sec("2026-02-04T16:00:00Z");
    const hours = (sec("2026-02-05T20:00:00Z") - start) / hour + 1;
    const { steps } = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), start, new Array(hours).fill(150), 60);
    const counts = steps.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.action.kind]: (acc[s.action.kind] ?? 0) + 1 }), {});
    // Wednesday's widen holds through Thursday's open and Thursday's pre-close: no recenter, no second widen.
    expect(counts).toEqual({ open: 1, widen_pre_close: 1, hold: hours - 2 });
    expect(steps[steps.length - 1].nextState.position?.widened).toBe(true);
  });

  it("narrows after the open only when the range is over 2.2× the regular-hours target", () => {
    const at = sec("2026-02-05T16:00:00Z");
    const bars = path(at, new Array(60).fill(150));
    const managed = (lower: number, upper: number): AgentState => {
      const state = createAgentState(NVDAX_USDC.address, 0);
      const position: ManagedPosition = {
        ...openPosition(10_000, 150, lower, upper, 1), lowerBinId: 0, upperBinId: 1, openedAt: at - 20 * hour, widened: true,
      };
      return { ...state, status: "active", position, lastRebalanceAt: at - 20 * hour };
    };
    // ±8% is under 2.2 × the 4% regular target: keep it.
    expect(evaluatePositionStep(managed(138, 162), frame(NVDAX_USDC, bars), policy).action.kind).toBe("hold");
    // ±20% is over it: narrow.
    const narrow = evaluatePositionStep(managed(120, 180), frame(NVDAX_USDC, bars), policy);
    expect(narrow.action.kind).toBe("recenter");
    expect(narrow.receipt?.memo).toMatch(/\|reopen_narrow$/);
    expect(narrow.nextState.position?.widened).toBe(false);
  });

  it("withdraws to idle tokens when the closed-hours premium breaks the limit", () => {
    const t = sec("2026-02-04T16:00:00Z");
    const opened = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), t, [150]).state;
    const night = sec("2026-02-05T03:00:00Z");
    const bars = path(night, [...new Array(40).fill(150), 154.5]);
    const premium = frame(NVDAX_USDC, bars, {
      equity: {
        ticker: "NVDA", ...src("https://query1.finance.yahoo.com/v8/finance/chart/NVDA"),
        lastRegularClose: { ts: sec("2026-02-04T20:30:00Z"), open: 150, high: 150, low: 150, close: 150, session: "regular" },
        latestExtended: null,
      },
    });
    const step = evaluatePositionStep(opened, premium, policy);
    expect(step.action.kind).toBe("exit_danger");
    expect(step.receipt?.reason).toMatch(/\+3\.00% vs NVDA last regular close while the market is closed/);
    expect(step.receipt?.reason).toMatch(/idle tokens/);
    expect(step.nextState.ledger.swapCostsUsd).toBe(opened.ledger.swapCostsUsd);
    const equity = step.receipt?.evidence.find((item) => item.label === "equity_reference");
    expect(equity?.source).toBe("yahoo_finance");
    expect(agentEquityUsd(step.nextState, 154.5, 1)).toBeCloseTo(step.marks.preActionEquityUsd, 6);
  });
});
