import type { Mandate } from "../lib/portfolio";
import { createHash } from "node:crypto";
import { freshEquityPrint } from "../engine/equity-strategy";
import { getUsMarketSession } from "../lib/market-hours";
import { estimateBarFeeUsd, fullExitCostBps, openPosition, swapDepthUsd, valueUsd } from "../engine/lp-math";
import { DEFAULT_MAX_EXIT_COST_BPS, validatePoolOverrides } from "../engine/policy";
import { RANGE_HORIZON_HOURS } from "../engine/volatility";
import type { PolicyConfig, PoolPolicyOverrides, StrategyProfileId } from "../lib/types";
import { auditDecisions, buildFrames, buildSolUsdIndex, replayPool, type PoolFrames, type PoolReplay, type Snapshot } from "./runner";

const HOUR = 3600;
const OFFSETS_HOURS = [0, 24, 48, 72, 96, 120, 144] as const;
const MIN_REAL_TRAIN_BARS = 720;
const MIN_REAL_TEST_BARS = 720;
const MAX_SAFETY_LOSS_USD = 100;
const round = (n: number) => Math.round(n * 100) / 100;
const median = (values: readonly number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};

export function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  })).digest("hex");
}

export function poolRegimeWindow({ frames }: PoolFrames) {
  const latest = frames.at(-1);
  return latest ? frames.filter(({ ts }) => ts > latest.ts - 720 * HOUR && ts <= latest.ts) : [];
}

/** At the latest decision time, measure the trailing 30 days. Fee/LVR uses a freshly centered ±10% LP each hour. */
export function classifyPoolRegime(framesData: PoolFrames, policy: PolicyConfig) {
  const frames = poolRegimeWindow(framesData);
  const latest = frames.at(-1);
  const notes = [
    "Fee/LVR estimates hourly fee capture and quadratic loss-versus-rebalancing for a centered ±10% range.",
    "Exit costs use modeled pair fees and depth; replay uses snapshot TVL proxies where historical depth is unavailable.",
  ];
  let fees = 0;
  let lvr = 0;
  const spreads: number[] = [];
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (frame.bar.synthetic) continue;
    const bar = frame.bar;
    if (frame.equity?.lastRegularClose?.close) {
      const { latestExtended, lastRegularClose } = frame.equity;
      const reference = latestExtended && latestExtended.ts > lastRegularClose.ts ? latestExtended.close : lastRegularClose.close;
      spreads.push(Math.abs(100 * (bar.usdClose / reference - 1)));
    }
    const p = frames[i - 1]?.bar.close ?? bar.open;
    if (!(p > 0 && bar.close > 0)) continue;
    const capitalUsd = policy.maxCapitalPerPoolUsd;
    const position = openPosition(capitalUsd, p, p * 0.9, p * 1.1, bar.quoteUsd);
    const logReturn = Math.log(bar.close / p);
    lvr += position.liquidity * Math.sqrt(p) * bar.quoteUsd / 4 * logReturn ** 2;
    fees += estimateBarFeeUsd({
      low: bar.low, high: bar.high, volumeUsd: bar.volumeUsd, lowerPrice: position.lowerPrice,
      upperPrice: position.upperPrice, capitalUsd, lpFeeRate: frame.fees.lpFeeRate,
      poolTvlUsd: frame.poolTvlUsd, deadPool: framesData.pool.category === "dead",
    }).feeUsd;
  }

  const dailyVolumes: number[] = [];
  for (let i = frames.length; i >= 24; i -= 24) {
    dailyVolumes.push(frames.slice(i - 24, i).reduce((sum, frame) => sum + frame.bar.volumeUsd, 0));
  }
  const dailyVolume = dailyVolumes[0] ?? 0;
  const realBars = frames.filter(({ bar }) => !bar.synthetic).length;
  const ageHours = latest ? Math.max(0, (latest.ts - Date.parse(framesData.createdAt) / 1000) / HOUR) : 0;
  const exitLimit = policy.maxExitCostBps ?? DEFAULT_MAX_EXIT_COST_BPS;
  const capital = policy.maxCapitalPerPoolUsd;
  const costAt = (size: number) => {
    if (!latest || size <= 0) return 0;
    const { quoteUsd: q, close: p } = latest.bar;
    return fullExitCostBps({ x: size / (2 * p * q), y: size / (2 * q) }, p, q, {
      ...latest.fees, depthUsd: swapDepthUsd(latest.poolTvlUsd, dailyVolume, latest.routeDepthUsd),
    });
  };
  const exitCostBpsAtCapital = latest ? round(costAt(capital)) : null;
  // Search up to the largest configurable allocation. Cost is monotone for a fixed 50/50 mix.
  let high = latest ? 1_000_000 : 0;
  let low = 0;
  if (costAt(high) <= exitLimit) low = high;
  else {
    for (let i = 0; i < 36; i++) {
      const mid = (low + high) / 2;
      if (costAt(mid) <= exitLimit) low = mid;
      else high = mid;
    }
  }
  const realCandleCoveragePct = round(realBars / Math.max(1, frames.length) * 100);
  const medianDailyVolumeUsd = round(median(dailyVolumes));
  const droughtDaysLast30 = dailyVolumes.filter((volume) => volume < policy.minDailyVolumeUsd).length;
  const feeToLvrRatio = lvr > 0 ? round(fees / lvr) : null;
  const profile: StrategyProfileId = !latest || framesData.pool.category !== "dead" && realBars < 168 ? "unproven"
    : framesData.pool.category === "dead" || costAt(capital) > exitLimit || realCandleCoveragePct < 60 ||
      medianDailyVolumeUsd < 3 * policy.minDailyVolumeUsd ? "thin_route"
      : framesData.pool.assetClass === "tokenized_stock" ? "anchored_rwa" : "liquid_major";

  return {
    profile, realCandleCoveragePct, ageHours: Number.isFinite(ageHours) ? round(ageHours) : 0, exitCostBpsAtCapital,
    exitCapacityUsd: Math.floor(low), medianDailyVolumeUsd, feeToLvrRatio,
    medianRealSpreadPct: spreads.length ? round(median(spreads)) : null, droughtDaysLast30, notes,
  };
}

export function splitFrames(data: PoolFrames) {
  const split = Math.floor(data.frames.length * 0.6);
  return { train: sliceFrames(data, 0, split), test: sliceFrames(data, split) };
}

function sliceFrames(data: PoolFrames, start: number, end?: number): PoolFrames {
  const frames = data.frames.slice(start, end);
  // Keep causal warm-up history on each frame; reset portfolio state at the first trading bar of every window.
  return { ...data, frames, bars: data.bars.slice(start, end) };
}

export function summarizeHorizonAudit(replay: PoolReplay, policy: PolicyConfig) {
  const summary: Record<string, { count: number; benefitUsd: number; positive: number; negative: number }> = {};
  function add(key: string, benefitUsd: number) {
    const row = summary[key] ??= { count: 0, benefitUsd: 0, positive: 0, negative: 0 };
    row.count++;
    row.benefitUsd = round(row.benefitUsd + benefitUsd);
    if (benefitUsd > 0) row.positive++;
    if (benefitUsd < 0) row.negative++;
  }
  const memoCodes = new Map(replay.contexts.map(({ receipt }) => [receipt.id, receipt.memo.split("|")[6]]));
  for (const entry of auditDecisions(replay, policy)) {
    add(`${entry.action}/${memoCodes.get(entry.receiptId)}@24h_or_reopen`, entry.benefitUsd);
  }
  for (const entry of auditDecisions(replay, policy, RANGE_HORIZON_HOURS)) {
    if (entry.action === "recenter" && entry.horizonHours === RANGE_HORIZON_HOURS) {
      add(`recenter/${memoCodes.get(entry.receiptId)}@${RANGE_HORIZON_HOURS}h`, entry.benefitUsd);
    }
  }
  const { framesData: { frames }, contexts, series } = replay;
  for (const { receipt, index, soldIdle } of contexts) {
    const endIndex = Math.min(index + 24, frames.length - 1);
    if (!soldIdle || endIndex <= index) continue;
    const start = frames[index].bar;
    const end = frames[endIndex].bar;
    const holding = valueUsd(soldIdle, end.close, end.quoteUsd) - valueUsd(soldIdle, start.close, start.quoteUsd);
    add(`idle_sale/${receipt.memo.split("|")[6]}@${endIndex - index}h`, series.agent[endIndex] - series.preActionEquity[index] - holding);
  }
  return summary;
}

interface ProposalInput {
  snapshot: Snapshot;
  proposalId: string;
  title: string;
  rationale: string;
  overrides: unknown;
  ownerPolicy: PolicyConfig;
  snapshotSha256: string;
}

export interface VerifyStrategyInput extends ProposalInput {
  mandate?: Mandate;
  poolAddress: string;
  profileId: StrategyProfileId;
}

export interface VerificationGate {
  id: "sample" | "oos_edge" | "concentration" | "train_consistency" | "drawdown" | "dead_pool" | "depth_sensitivity";
  passed: boolean;
  details: string;
}

export type VerificationVerdict = "approved" | "rejected" | "insufficient_sample";

export function ownerPolicyForVerification({ strategyProfiles, ...policy }: PolicyConfig) {
  void strategyProfiles;
  return policy;
}

function framesFor(input: VerifyStrategyInput, lookback: number, untilTs?: number) {
  const snap = input.snapshot.pools.find(({ pool }) => pool.address === input.poolAddress);
  if (!snap) throw new Error("Unknown snapshot pool");
  return buildFrames(input.snapshot, snap, buildSolUsdIndex(input.snapshot.pools), {
    ...ownerPolicyForVerification(input.ownerPolicy), volatilityLookbackHours: lookback,
  }, { untilTs });
}

function maxDrawdown(series: number[], capital: number) {
  let peak = capital;
  let drawdown = 0;
  for (const equity of series) {
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  return round(drawdown);
}

function compareWindow(data: PoolFrames, baseline: PolicyConfig, candidate: PolicyConfig, mandate?: Mandate) {
  const capital = mandate && data.frames.length ? mandate.amount * data.frames[0].bar.usdClose : baseline.maxCapitalPerPoolUsd;
  const base = data.frames.length ? replayPool(data, baseline, capital, mandate) : null;
  const trial = data.frames.length ? replayPool(data, candidate, capital, mandate) : null;
  const defaultPnlUsd = base?.result.agentPnlUsd ?? 0;
  const candidatePnlUsd = trial?.result.agentPnlUsd ?? 0;
  const signatures = (replay: PoolReplay | null) => new Map(replay?.contexts.flatMap(({ receipt, soldIdle }) => {
    const code = receipt.memo.split("|")[6];
    if (receipt.action.kind === "skip_policy" && code !== "exit_capacity") return [];
    return [[receipt.ts, JSON.stringify([code, receipt.action, Boolean(soldIdle),
      receipt.evidence[0]?.values.swapCostUsd])]] as const;
  }));
  const before = signatures(base);
  const after = signatures(trial);
  const changedDecisions = [...new Set([...before.keys(), ...after.keys()])]
    .filter((ts) => before.get(ts) !== after.get(ts)).length;
  return {
    base, trial, metrics: {
      fromTs: data.bars[0]?.ts ?? null, toTs: data.frames.at(-1)?.ts ?? null, hours: data.frames.length,
      realBars: data.bars.filter((bar) => !bar.synthetic).length, startingCapitalUsd: capital,
      defaultPnlUsd, candidatePnlUsd, holdPnlUsd: base?.result.holdPnlUsd ?? 0,
      staticRangePnlUsd: base?.result.staticRangePnlUsd ?? 0, deltaVsDefaultUsd: round(candidatePnlUsd - defaultPnlUsd),
      defaultMaxDrawdownUsd: maxDrawdown(base?.series.agent ?? [], capital),
      candidateMaxDrawdownUsd: maxDrawdown(trial?.series.agent ?? [], capital), changedDecisions,
    },
  };
}

// An isolated replay can have a verified equity reference before a pool is
// registered for execution. Live validators still require a tracked address.
export function validateReplayOverrides(input: VerifyStrategyInput) {
  const { snapshot, poolAddress, overrides, ownerPolicy } = input;
  const pool = snapshot.pools.find(s => s.pool.address === poolAddress)?.pool;
  const isolatedEquity = snapshot.researchOnly && pool?.assetClass === "tokenized_stock" &&
    pool.equityTicker && snapshot.stockIdentities.get(pool.tokenX.address)?.ticker === pool.equityTicker;
  return validatePoolOverrides(overrides, ownerPolicy, isolatedEquity ? undefined : poolAddress);
}

function prepare(input: VerifyStrategyInput) {
  if (input.snapshot.manifestSha256 !== input.snapshotSha256) throw new Error("Snapshot hash mismatch");
  const baseline = ownerPolicyForVerification(input.ownerPolicy);
  const overrides = validateReplayOverrides(input);
  const candidate = { ...baseline, ...overrides };
  const lookback = Math.max(candidate.volatilityLookbackHours, baseline.volatilityLookbackHours);
  const data = framesFor(input, lookback);
  const split = splitFrames(data);
  const train = data.pool.dex === "meteora-dlmm-pro" && split.train.frames.length
    ? framesFor(input, lookback, split.train.frames.at(-1)?.ts) : split.train;
  return { baseline, candidate, overrides, data, train, test: split.test };
}

export function evaluateTrainingOnly(input: VerifyStrategyInput) {
  const { baseline, candidate, train } = prepare(input);
  return compareWindow(train, baseline, candidate, input.mandate).metrics;
}

function stockEvidence(snapshot: Snapshot, train: PoolFrames) {
  const identity = snapshot.stockIdentities.get(train.pool.tokenX.address);
  if (!identity) return;
  // Classify by completed reference prices at decision time, never by future
  // bars from the full reference series attached to PoolFrames.
  const regular: number[] = [];
  const post: number[] = [];
  for (const frame of train.frames) {
    if (frame.bar.synthetic || !(frame.bar.volumeUsd > 0)) continue;
    const session = getUsMarketSession(frame.ts * 1000).session;
    if (session !== "regular" && session !== "post") continue;
    const ref = freshEquityPrint(frame, session);
    if (ref) (session === "regular" ? regular : post).push(Math.abs(100 * (frame.bar.usdClose / ref.close - 1)));
  }
  const summarize = (values: number[]) => ({
    matchedHours: values.length, medianAbsoluteSpreadPct: values.length ? round(median(values)) : null,
  });
  return { ...identity, quote: train.pool.tokenY.symbol, cutoffTs: train.frames.at(-1)?.ts,
    priceSource: train.frames[0]?.equity?.endpoint,
    poolSource: snapshot.pools.find(({ pool }) => pool.address === train.pool.address)?.sources.ohlcvUsd.endpoint,
    regular: summarize(regular), post: summarize(post) };
}

export function inspectTrainingEvidence(input: VerifyStrategyInput) {
  const { baseline, train } = prepare({ ...input, overrides: {} });
  const replay = train.frames.length ? replayPool(train, baseline, undefined, input.mandate) : null;
  return {
    train,
    regime: classifyPoolRegime(train, baseline),
    stock: stockEvidence(input.snapshot, train),
    audit: replay ? summarizeHorizonAudit(replay, baseline) : {},
  };
}

function scaleDepth(data: PoolFrames, factor: number): PoolFrames {
  return { ...data, frames: data.frames.map((f) => ({
    ...f, poolTvlUsd: f.poolTvlUsd * factor,
    routeDepthUsd: f.routeDepthUsd === undefined ? undefined : f.routeDepthUsd * factor,
  })) };
}

function hasDepthRules(policy: PolicyConfig, overrides: PoolPolicyOverrides) {
  return !!overrides.blueprint || policy.droughtExitMode === "exit_cost_aware" || policy.enforceExitCapacity === true || overrides.maxExitCostBps !== undefined;
}

function verdictFor(gates: VerificationGate[]): VerificationVerdict {
  const safety = ["drawdown", "dead_pool", "depth_sensitivity"];
  if (gates.some((gate) => safety.includes(gate.id) && !gate.passed)) return "rejected";
  if (gates.some((gate) => gate.id === "sample" && !gate.passed)) return "insufficient_sample";
  return gates.every(({ passed }) => passed) ? "approved" : "rejected";
}

export function verifyStrategyProposal(input: VerifyStrategyInput) {
  const { baseline, candidate, overrides, data, train, test } = prepare(input);
  const trainMetrics = compareWindow(train, baseline, candidate, input.mandate).metrics;
  const testComparison = compareWindow(test, baseline, candidate, input.mandate);
  const testMetrics = testComparison.metrics;
  const fullComparison = compareWindow(data, baseline, candidate, input.mandate);
  const full = fullComparison.metrics;
  const offsets = OFFSETS_HOURS.map((h) => h === 0 ? testMetrics : compareWindow(sliceFrames(test, h), baseline, candidate, input.mandate).metrics);
  const offsetDeltasUsd = offsets.map((result) => result.hours ? result.deltaVsDefaultUsd : null);
  const availableOffsets = offsetDeltasUsd.filter((delta): delta is number => delta !== null);
  const medianOffsetDeltaUsd = round(median(availableOffsets));
  const positiveOffsets = availableOffsets.filter((delta) => delta > 0).length;
  const distinctOffsetOutcomes = new Set(availableOffsets.map((delta) => delta.toFixed(2))).size;
  const syntheticOffsetStarts = OFFSETS_HOURS.filter((h) => test.bars[h]?.synthetic).length;
  const defaultOffsetPnls = offsets.filter((offset) => offset.hours).map((offset) => offset.defaultPnlUsd);
  const defaultOffsetNoiseUsd = defaultOffsetPnls.length
    ? round((Math.max(...defaultOffsetPnls) - Math.min(...defaultOffsetPnls)) / 2) : 0;
  // Daily paired delta jackknife: verify the test edge does not depend on a single day.
  const baseSeries = testComparison.base?.series.agent ?? [];
  const trialSeries = testComparison.trial?.series.agent ?? [];
  let bestDayDeltaUsd = 0;
  for (let i = 0; i < Math.min(baseSeries.length, trialSeries.length); i += 24) {
    const end = Math.min(i + 24, Math.min(baseSeries.length, trialSeries.length)) - 1;
    const prevDiff = i > 0 ? trialSeries[i - 1] - baseSeries[i - 1] : 0;
    const dayDelta = (trialSeries[end] - baseSeries[end]) - prevDiff;
    if (dayDelta > bestDayDeltaUsd) bestDayDeltaUsd = dayDelta;
  }
  bestDayDeltaUsd = round(bestDayDeltaUsd);
  const tvlSensitivity = hasDepthRules(candidate, overrides) || hasDepthRules(baseline, {})
    ? [0.25, 4].map((tvlScale) => ({
      tvlScale, deltaVsDefaultUsd: compareWindow(scaleDepth(test, tvlScale), baseline, candidate, input.mandate).metrics.deltaVsDefaultUsd,
    })) : [];
  const drawdownChange = round(testMetrics.candidateMaxDrawdownUsd - testMetrics.defaultMaxDrawdownUsd);
  const realTrainBars = trainMetrics.realBars;
  const realTestBars = testMetrics.realBars;
  const changedDecisions = testMetrics.changedDecisions;
  const trainDeltaVsDefaultUsd = trainMetrics.deltaVsDefaultUsd;
  const testDeltaVsDefaultUsd = testMetrics.deltaVsDefaultUsd;
  const exBestDayDeltaUsd = round(testDeltaVsDefaultUsd - bestDayDeltaUsd);
  const gates: VerificationGate[] = [
    { id: "sample", passed: realTrainBars >= MIN_REAL_TRAIN_BARS && realTestBars >= MIN_REAL_TEST_BARS && changedDecisions >= 2,
      details: `${realTrainBars} train / ${realTestBars} test observed bars (minimum ${MIN_REAL_TEST_BARS} each), ${changedDecisions} changed decisions (minimum 2)` },
    { id: "oos_edge", passed: testDeltaVsDefaultUsd > 0 && medianOffsetDeltaUsd > 0 && positiveOffsets >= 5 &&
      syntheticOffsetStarts <= 1 && defaultOffsetNoiseUsd > 0 && distinctOffsetOutcomes >= 2,
      details: `Test $${testDeltaVsDefaultUsd}; offset median $${medianOffsetDeltaUsd}; ${positiveOffsets}/7 positive (${distinctOffsetOutcomes} distinct, ${syntheticOffsetStarts} synthetic starts, noise $${defaultOffsetNoiseUsd})` },
    { id: "concentration", passed: exBestDayDeltaUsd > 0 && testDeltaVsDefaultUsd > defaultOffsetNoiseUsd,
      details: `Ex-best-day test delta $${exBestDayDeltaUsd} (best day $${bestDayDeltaUsd}); offset noise $${defaultOffsetNoiseUsd}` },
    { id: "train_consistency", passed: trainDeltaVsDefaultUsd >= 0, details: `Train $${trainDeltaVsDefaultUsd}` },
    { id: "drawdown", passed: drawdownChange <= MAX_SAFETY_LOSS_USD,
      details: `Test drawdown difference $${drawdownChange} (maximum $${MAX_SAFETY_LOSS_USD})` },
  ];
  if (data.pool.category === "dead") {
    const worstDelta = Math.min(trainDeltaVsDefaultUsd, testDeltaVsDefaultUsd, full.deltaVsDefaultUsd);
    gates.push({ id: "dead_pool", passed: worstDelta >= -MAX_SAFETY_LOSS_USD,
      details: `Worst dead-pool delta $${worstDelta} across train, test and full replay` });
  }
  if (tvlSensitivity.length) {
    gates.push({ id: "depth_sensitivity", passed: tvlSensitivity.every(({ deltaVsDefaultUsd }) => deltaVsDefaultUsd >= 0),
      details: tvlSensitivity.map(({ tvlScale, deltaVsDefaultUsd }) => `${tvlScale}x TVL: $${deltaVsDefaultUsd}`).join(", ") });
  }
  const audit = {
    baseline: fullComparison.base ? summarizeHorizonAudit(fullComparison.base, baseline) : {},
    candidate: fullComparison.trial ? summarizeHorizonAudit(fullComparison.trial, candidate) : {},
  };
  if (input.mandate) {
    gates.push({ id: "oos_edge", passed: testMetrics.candidatePnlUsd > testMetrics.holdPnlUsd &&
      offsets.filter(m => m.candidatePnlUsd > m.holdPnlUsd).length >= 5,
      details: "Must beat holding the original stock amount on the test split and at least five starts." });
  }
  const scorecard = {
    ...(input.mandate ? { mandate: input.mandate } : {}),
    proposalId: input.proposalId, title: input.title, rationale: input.rationale, profileId: input.profileId,
    poolAddress: input.poolAddress, poolName: data.pool.name, overrides,
    snapshotSha256: input.snapshotSha256, ownerPolicySha256: canonicalSha256(baseline),
    train: trainMetrics, test: testMetrics, full, realTrainBars, realTestBars, changedDecisions,
    trainDeltaVsDefaultUsd, testDeltaVsDefaultUsd, bestDayDeltaUsd, exBestDayDeltaUsd,
    offsetHours: OFFSETS_HOURS, offsetDeltasUsd, medianOffsetDeltaUsd, positiveOffsets, distinctOffsetOutcomes,
    syntheticOffsetStarts, defaultOffsetNoiseUsd, tvlSensitivity,
    audit, gates, verdict: verdictFor(gates),
  };
  return { ...scorecard, scorecardSha256: canonicalSha256(scorecard) };
}

export type StrategyScorecard = ReturnType<typeof verifyStrategyProposal>;

export function verifyPortfolioProposal(input: ProposalInput) {
  const owner = ownerPolicyForVerification(input.ownerPolicy);
  const scorecards = input.snapshot.pools.map(({ pool }) => {
    const data = framesFor({ ...input, poolAddress: pool.address, profileId: "unproven" }, owner.volatilityLookbackHours);
    const profileId = classifyPoolRegime(data, owner).profile;
    return verifyStrategyProposal({ ...input, poolAddress: pool.address, profileId });
  });
  return { scorecards, portfolio: summarizePortfolioProposal(scorecards, input.snapshot) };
}

export function summarizePortfolioProposal(scorecards: StrategyScorecard[], snapshot: Snapshot) {
  const dead = new Set(snapshot.pools.filter(({ pool }) => pool.category === "dead").map(({ pool }) => pool.address));
  const eligible = scorecards.filter((card) => card.realTestBars >= MIN_REAL_TEST_BARS);
  const deadScores = scorecards.filter((card) => dead.has(card.poolAddress));
  const sum = (read: (scorecard: StrategyScorecard) => number) => round(scorecards.reduce((n, card) => n + read(card), 0));
  const trainDeltaVsDefaultUsd = sum((card) => card.trainDeltaVsDefaultUsd);
  const testDeltaVsDefaultUsd = sum((card) => card.testDeltaVsDefaultUsd);
  const offsetDeltasUsd = OFFSETS_HOURS.map((_, i) => sum((card) => card.offsetDeltasUsd[i] ?? 0));
  const medianOffsetDeltaUsd = round(median(offsetDeltasUsd));
  const positiveOffsets = offsetDeltasUsd.filter((delta) => delta > 0).length;
  const safety = (id: VerificationGate["id"]) => scorecards.filter((card) => card.gates.some((gate) => gate.id === id && !gate.passed));
  const gates: VerificationGate[] = [
    { id: "sample", passed: eligible.some((card) => card.changedDecisions >= 2),
      details: "At least one pool must have 720 observed test bars and two changed decisions." },
    { id: "oos_edge", passed: testDeltaVsDefaultUsd > 0 && medianOffsetDeltaUsd > 0 && positiveOffsets >= 5,
      details: `Portfolio test $${testDeltaVsDefaultUsd}; offset median $${medianOffsetDeltaUsd}; ${positiveOffsets}/7 positive` },
    { id: "train_consistency", passed: trainDeltaVsDefaultUsd >= 0, details: `Portfolio train $${trainDeltaVsDefaultUsd}` },
    { id: "drawdown", passed: !safety("drawdown").length,
      details: "Each pool must stay within the $100 drawdown tolerance." },
    { id: "dead_pool", passed: !safety("dead_pool").length,
      details: `${deadScores.length} dead pools checked independently; safety losses cannot be netted against other pools.` },
  ];
  if (scorecards.some((card) => card.tvlSensitivity.length)) {
    gates.push({ id: "depth_sensitivity", passed: !safety("depth_sensitivity").length,
      details: "Each pool must retain a non-negative test edge at 0.25x and 4x depth." });
  }
  const summary = {
    proposalId: scorecards[0]?.proposalId, trainDeltaVsDefaultUsd, testDeltaVsDefaultUsd, offsetDeltasUsd,
    medianOffsetDeltaUsd, positiveOffsets, fullDeltaVsDefaultUsd: sum((card) => card.full.deltaVsDefaultUsd),
    gates, verdict: verdictFor(gates),
  };
  return { ...summary, scorecardSha256: canonicalSha256(summary) };
}
