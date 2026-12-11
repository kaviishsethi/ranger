import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "../src/engine/policy";
import { TRACKED_POOLS } from "../src/lib/pools";
import { buildFrames, buildSolUsdIndex, loadSnapshot, replayPool } from "../src/replay/runner";
import {
  canonicalSha256, evaluateTrainingOnly, splitFrames, verifyStrategyProposal, type VerifyStrategyInput,
} from "../src/replay/verifier";

const snapshot = loadSnapshot("data/snapshots/v1", true);
function proposal(index: number, overrides: VerifyStrategyInput["overrides"]): VerifyStrategyInput {
  return {
    snapshot, poolAddress: TRACKED_POOLS[index].address, profileId: "unproven", proposalId: "verify-test",
    title: "Verification fixture", rationale: "Exercise the walk-forward public interface", ownerPolicy: DEFAULT_POLICY,
    snapshotSha256: snapshot.manifestSha256, overrides,
  };
}

describe("walk-forward verification", () => {
  it("splits bars chronologically, carries causal warm-up and supplies long lookback history", () => {
    const data = buildFrames(snapshot, snapshot.pools[0], buildSolUsdIndex(snapshot.pools), {
      ...DEFAULT_POLICY, volatilityLookbackHours: 96,
    });
    const { train, test } = splitFrames(data);
    expect(train.bars.length).toBe(2591);
    expect(test.bars.length).toBe(1728);
    expect(train.frames.at(-1)?.ts).toBe(test.bars[0].ts);
    expect(test.frames[0].history).toHaveLength(97);
    expect(test.frames[0].history.at(-1)).toEqual(test.bars[0]);
  });

  it("starts all comparators with the same endowment under a lower deployment cap", () => {
    const data = buildFrames(snapshot, snapshot.pools[0], buildSolUsdIndex(snapshot.pools));
    const capped = replayPool(data, { ...DEFAULT_POLICY, maxCapitalPerPoolUsd: 5_000 }, 10_000);
    const baseline = replayPool(data, DEFAULT_POLICY, 10_000);
    expect(capped.series.preActionEquity[0]).toBeCloseTo(10_000, 8);
    expect(capped.series.hold[0]).toBeCloseTo(10_000, 8);
    expect(capped.series.staticRange).toEqual(baseline.series.staticRange);
    expect(capped.result.receipts.find(({ action }) => action.kind === "open")?.action).toMatchObject({
      capitalUsd: expect.any(Number),
    });
    expect(capped.result.receipts.flatMap(({ action }) => action.kind === "open" ? [action.capitalUsd] : [])[0]).toBeLessThanOrEqual(5000);
  });

  it("exposes training metrics only and is invariant to held-out candle values", () => {
    const input = proposal(0, { volatilityLookbackHours: 96 });
    const first = snapshot.pools[0];
    const split = Math.floor(first.ohlcvUsd.length * 0.6);
    const altered = {
      ...snapshot, pools: [{ ...first, ohlcvUsd: first.ohlcvUsd.map((bar, index) =>
        index < split ? bar : { ...bar, volumeUsd: bar.volumeUsd * 10 }) }, ...snapshot.pools.slice(1)],
    };
    const metrics = evaluateTrainingOnly(input);
    expect(evaluateTrainingOnly({ ...input, snapshot: altered })).toEqual(metrics);
    expect(metrics.hours).toBe(2591);
    expect(metrics).not.toHaveProperty("offsetDeltasUsd");
    expect(metrics).not.toHaveProperty("verdict");
    expect(metrics).not.toHaveProperty("test");
  });

  it("rejects higher held-out drawdown despite positive NVDAx/SOL edge at all offsets and depth stresses", () => {
    const result = verifyStrategyProposal(proposal(4, { droughtExitMode: "exit_cost_aware", enforceExitCapacity: true }));
    expect(result.testDeltaVsDefaultUsd).toBe(374.34);
    expect(result.offsetHours).toEqual([0, 24, 48, 72, 96, 120, 144]);
    expect(result.offsetDeltasUsd).toHaveLength(7);
    expect(result.positiveOffsets).toBe(7);
    expect(result.tvlSensitivity).toEqual([{ tvlScale: 0.25, deltaVsDefaultUsd: 903.82 }, { tvlScale: 4, deltaVsDefaultUsd: 277.57 }]);
    expect(result.gates).toContainEqual(expect.objectContaining({ id: "drawdown", passed: false }));
    expect(result.verdict).toBe("rejected");
    const { scorecardSha256, ...content } = result;
    expect(canonicalSha256(content)).toBe(scorecardSha256);
  }, 15_000);

  it("marks short Pro histories insufficient and reports unavailable offsets", () => {
    const result = verifyStrategyProposal(proposal(10, { droughtExitMode: "exit_cost_aware", enforceExitCapacity: true }));
    expect(result.realTestBars).toBe(29);
    expect(result.verdict).toBe("insufficient_sample");
    expect(result.offsetDeltasUsd).toEqual([0, 0, null, null, null, null, null]);
  });

  it("does not pass the wider-range control on SOL/USDC", () => {
    const result = verifyStrategyProposal(proposal(0, { rangeSigmaMultiplier: 3 }));
    expect(result.testDeltaVsDefaultUsd).toBeLessThan(0);
    expect(result.verdict).toBe("rejected");
  });

  it("blocks degenerate synthetic start offsets and sparse training windows on NVDAx/USDC", () => {
    const result = verifyStrategyProposal(proposal(3, { minRebalanceIntervalSec: 172_800 }));
    expect(result.realTrainBars).toBeLessThan(720);
    expect(result.syntheticOffsetStarts).toBe(7);
    expect(result.distinctOffsetOutcomes).toBe(1);
    expect(result.gates).toContainEqual(expect.objectContaining({ id: "sample", passed: false }));
    expect(result.gates).toContainEqual(expect.objectContaining({ id: "oos_edge", passed: false }));
    expect(result.gates).toContainEqual(expect.objectContaining({ id: "concentration" }));
    expect(result.verdict).toBe("insufficient_sample");
  });
});
