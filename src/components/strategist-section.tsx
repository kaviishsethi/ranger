"use client";

import clsx from "clsx";
import { Check, RotateCw, ShieldAlert, Sparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { integer, pct, tone, usd, usdCompact, utc } from "@/lib/format";
import type { PoolPolicyOverrides, StrategyProfileId } from "@/lib/types";
import { ArchCrest } from "./ornament";
import type { PortfolioHypothesis, ScreenedPool, StrategistDossier, StrategistPayload, StrategistProposal } from "./types";
import { buttonClass, CoinGeckoCredit, Disclosure, fetchJson, FetchError, FigureLabel, SelectChevron, selectClass, StatusDot, Tag } from "./ui";

const Money = ({ value, className }: { value: number; className?: string }) => (
  <span className={clsx("num whitespace-nowrap", tone(value), className)}>{usd(value, { signed: true })}</span>
);

const profileLabels: Record<StrategyProfileId, string> = {
  liquid_major: "Liquid major",
  anchored_rwa: "Anchored stock",
  thin_route: "Thin route",
  unproven: "Unproven",
};

const flagLabels: Record<string, string> = {
  thin_tvl: "Thin TVL",
  drought_chronic: "Chronic drought",
  low_fee_lvr: "Low base fee/LVR",
  fee_lvr_unmeasured: "Fee/LVR unmeasured",
  short_history: "Short history",
  stale_prints: "Stale prints",
  exit_cost_high: "High exit cost",
  known_dead: "Dead pool",
  config_unverified: "Config unverified",
  liquidity_outflow: "Liquidity outflow",
  regime_shift: "Volume shift",
  stock_spread_high: "High stock spread",
  stock_spread_unmeasured: "Spread unmeasured",
};

const gateLabels: Record<string, string> = {
  sample: "OOS sample",
  oos_edge: "OOS edge",
  concentration: "Single-day jackknife",
  train_consistency: "Train sign",
  drawdown: "Drawdown",
  dead_pool: "Dead-pool safety",
  depth_sensitivity: "Depth 0.25×/4×",
};

const hypothesisTitles: Record<string, string> = {
  drought_exit_cost_aware: "Exit-cost-aware drought handling",
  drought_with_exit_capacity: "Drought handling + exit-capacity gate",
  range_sigma_3: "Widen ranges to 3σ",
  cooldown_48h: "Increase rebalance cooldown to 48h",
  closed_spread_5pct: "Widen closed-session spread to 5%",
  closed_spread_1_5pct: "Tighten closed-session spread to 1.5%",
  lookback_96h: "Extend volatility lookback to 96h",
};

function formatOverrides(overrides: PoolPolicyOverrides): string[] {
  const parts: string[] = [];
  if (overrides.droughtExitMode) {
    parts.push(overrides.droughtExitMode === "exit_cost_aware" ? "Drought → idle when exit cheap" : "Drought → sell to USDC");
  }
  if (overrides.maxExitCostBps !== undefined) parts.push(`Max exit cost ${overrides.maxExitCostBps} bps`);
  if (overrides.enforceExitCapacity) parts.push("Exit-capacity entry gate on");
  if (overrides.maxCapitalPerPoolUsd !== undefined) parts.push(`Cap ${usd(overrides.maxCapitalPerPoolUsd, { whole: true })}`);
  if (overrides.minRebalanceIntervalSec !== undefined) parts.push(`Cooldown ${Math.round(overrides.minRebalanceIntervalSec / 3600)}h`);
  if (overrides.maxSwapCostBps !== undefined) parts.push(`Swap cap ${overrides.maxSwapCostBps} bps`);
  if (overrides.volatilityLookbackHours !== undefined) parts.push(`Lookback ${overrides.volatilityLookbackHours}h`);
  if (overrides.rangeSigmaMultiplier !== undefined) parts.push(`Range ${overrides.rangeSigmaMultiplier}σ`);
  if (overrides.minHalfWidthPct !== undefined) parts.push(`Min width ±${overrides.minHalfWidthPct}%`);
  if (overrides.maxHalfWidthPct !== undefined) parts.push(`Max width ±${overrides.maxHalfWidthPct}%`);
  if (overrides.maxClosedSpreadPct !== undefined) parts.push(`Closed spread ±${overrides.maxClosedSpreadPct}%`);
  if (overrides.minDailyVolumeUsd !== undefined) parts.push(`Min 24h vol ${usd(overrides.minDailyVolumeUsd, { whole: true })}`);
  return parts;
}

function verdictMeta(verdict: StrategistProposal["verdict"]): { label: string; tone: "sage" | "rose" | "amber" } {
  if (verdict === "approved") return { label: "Approved", tone: "sage" };
  if (verdict === "rejected") return { label: "Rejected", tone: "rose" };
  return { label: "Insufficient sample", tone: "amber" };
}

function tierMeta(tier: ScreenedPool["tier"]): { label: string; tone: "sage" | "amber" | "rose" } {
  if (tier === "recommended") return { label: "Recommended", tone: "sage" };
  if (tier === "watchlist") return { label: "Watchlist", tone: "amber" };
  return { label: "Avoid", tone: "rose" };
}

function provenanceCopy(dossier: StrategistDossier) {
  const { provenance } = dossier;
  if (provenance.mode === "live_llm") {
    const model = provenance.model ?? provenance.provider ?? "LLM";
    const stats = provenance.turns !== undefined ? ` · ${provenance.turns} turns, ${provenance.toolCalls ?? 0} tool calls` : "";
    return { badge: `Live LLM · ${model}`, detail: `Verified run ${utc(Date.parse(provenance.generatedAt) / 1000)}${stats}` };
  }
  if (provenance.mode === "deterministic_fallback") {
    return {
      badge: "Deterministic run",
      detail: `Offline synthesis against snapshot ${provenance.snapshotSha256.slice(0, 12)} · no LLM API key required`,
    };
  }
  return {
    badge: "Committed dossier",
    detail: `Reproducible offline artifact · snapshot ${provenance.snapshotSha256.slice(0, 12)} · ${provenance.generatedAt.slice(0, 10)}`,
  };
}

export function StrategistSection({
  strategist,
  onUpdated,
}: {
  strategist: StrategistPayload;
  onUpdated: () => Promise<void>;
}) {
  const [running, setRunning] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selectedPool, setSelectedPool] = useState<string>("all");

  const { dossier, providerStatus, activeProfiles } = strategist;
  const activeCount = Object.keys(activeProfiles).length;

  async function runStrategist() {
    if (running) return;
    setRunning(true);
    const work = fetchJson<StrategistDossier>("/api/strategist/run", {
      method: "POST",
      body: JSON.stringify({ mode: "auto" }),
    });
    toast.promise(work, {
      loading: providerStatus.configured
        ? `Running ${providerStatus.model ?? "LLM"} strategist and walk-forward verifier…`
        : "Running deterministic strategist and walk-forward verifier…",
      success: (next) => {
        const approved = next.proposals.filter((p) => p.verdict === "approved").length;
        return {
          message: `Verified ${next.proposals.length} pool scorecards · ${approved} approved`,
          description: next.provenance.mode === "live_llm"
            ? `Generated with ${next.provenance.model ?? next.provenance.provider} and re-checked deterministically.`
            : "No LLM API key configured; completed deterministic walk-forward verification offline.",
        };
      },
      error: (error: Error) => ({ message: "Strategist run failed", description: error.message }),
    });
    try {
      await work;
      await onUpdated();
    } catch {
      // Toast reports the failure.
    } finally {
      setRunning(false);
    }
  }

  async function mutateProfile(
    poolAddress: string,
    proposalId: string,
    scorecardSha256: string,
    action: "apply" | "remove",
    poolName: string,
  ) {
    const key = `${action}:${poolAddress}:${scorecardSha256}`;
    if (busyKey) return;
    setBusyKey(key);
    const work = fetchJson("/api/strategist/apply", {
      method: "POST",
      body: JSON.stringify({ poolAddress, proposalId, scorecardSha256, action }),
    });
    toast.promise(work, {
      loading: action === "apply" ? `Re-verifying and applying profile to ${poolName}…` : `Reverting ${poolName} to base policy…`,
      success: action === "apply"
        ? { message: `Verified profile active on ${poolName}`, description: "Applied within owner safety bounds; signing/execution rules unchanged." }
        : { message: `Reverted ${poolName} to base policy` },
      error: (error: Error) => ({ message: action === "apply" ? "Could not apply profile" : "Could not revert profile", description: error.message }),
    });
    try {
      await work;
      await onUpdated();
    } catch (caught) {
      if (caught instanceof FetchError && caught.status === 409) {
        await onUpdated();
      }
    } finally {
      setBusyKey(null);
    }
  }

  if (!dossier) {
    return (
      <section aria-labelledby="strategist" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h2 id="strategist" className="m-0 font-display text-[24px] leading-[1.18] font-semibold tracking-[-0.01em] text-ink sm:text-[26px]">
              AI Strategist and walk-forward verification
            </h2>
            <p className="m-0 max-w-[70ch] text-[15px] leading-[1.5] text-ink-soft">
              No verified strategist dossier is loaded yet. Run deterministic verification offline or connect an LLM key to explore bounded overrides.
            </p>
          </div>
          <button type="button" className={buttonClass.secondary} disabled={running} onClick={() => void runStrategist()}>
            <Sparkles aria-hidden className="size-4" />
            {running ? "Verifying…" : "Run strategist"}
          </button>
        </div>
      </section>
    );
  }

  const approved = dossier.proposals.filter((p) => p.verdict === "approved");
  const rejectedCount = dossier.proposals.filter((p) => p.verdict === "rejected").length;
  const insufficientCount = dossier.proposals.filter((p) => p.verdict === "insufficient_sample").length;
  const provenance = provenanceCopy(dossier);
  const screenedPools = dossier.screening.pools;
  const filteredProposals = selectedPool === "all"
    ? dossier.proposals
    : dossier.proposals.filter((p) => p.poolAddress === selectedPool);

  return (
    <section aria-labelledby="strategist" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 id="strategist" className="m-0 font-display text-[24px] leading-[1.18] font-semibold tracking-[-0.01em] text-ink sm:text-[26px]">
            AI Strategist and walk-forward verification
          </h2>
          <p className="m-0 max-w-[74ch] text-[15px] leading-[1.5] text-ink-soft">
            Live LLM runs explore strictly on the 60% training split before independent held-out scoring. Offline runs
            verify a fixed benchmark suite on the 60/40 split across seven start offsets, single-day jackknife, drawdown,
            and depth-stress gates. Tightening-only owner safety limits apply to every override.
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-muted">
            <Tag tone={dossier.provenance.mode === "live_llm" ? "sage" : "plain"}>{provenance.badge}</Tag>
            <span className="num">{provenance.detail}</span>
            {!providerStatus.configured && (
              <span>· Set <code className="font-mono text-[12px] text-ink-soft">OPENCODE_GO_API_KEY</code>, <code className="font-mono text-[12px] text-ink-soft">ANTHROPIC_API_KEY</code> or <code className="font-mono text-[12px] text-ink-soft">OPENAI_API_KEY</code> for live LLM tool-use</span>
            )}
          </div>
        </div>
        <button
          type="button"
          className={clsx(buttonClass.secondary, "gap-1.5")}
          disabled={running}
          aria-busy={running || undefined}
          onClick={() => void runStrategist()}
        >
          {running ? <RotateCw aria-hidden className="size-4 animate-spin" /> : <Sparkles aria-hidden className="size-4" />}
          {running ? "Verifying…" : providerStatus.configured ? "Run live strategist" : "Re-run verifier"}
        </button>
      </div>

      <div className="plate-framed p-1.5">
        <ArchCrest />
        <div className="relative grid grid-cols-2 lg:grid-cols-4">
          <SummaryCell label="Approved overrides" value={`${approved.length} / ${dossier.proposals.length}`} className="border-r border-b border-line lg:border-b-0">
            Passed all 60/40 walk-forward, 7-offset and drawdown gates
          </SummaryCell>
          <SummaryCell label="Rejected hypotheses" value={integer(rejectedCount)} className="border-b border-line lg:border-r lg:border-b-0">
            Failed out-of-sample edge, drawdown, or TVL depth checks
          </SummaryCell>
          <SummaryCell label="Insufficient sample" value={integer(insufficientCount)} className="border-r border-line">
            Below 720 real train/test candles or fewer than 2 changed decisions
          </SummaryCell>
          <SummaryCell label="Active in runtime policy" value={integer(activeCount)}>
            {activeCount === 0 ? "All pools currently use base owner policy" : `${activeCount} pool ${activeCount === 1 ? "override" : "overrides"} active for next check`}
          </SummaryCell>
        </div>
      </div>

      {/* Installed profiles remain visible & revertible even when a newer dossier has zero approvals */}
      {activeCount > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="m-0 font-display text-[21px] leading-[1.2] font-semibold text-ink">
            Active verified overrides ({activeCount})
          </h3>
          <ul className="m-0 flex list-none flex-col overflow-hidden rounded-[6px] border border-line-strong bg-raised p-0">
            {Object.entries(activeProfiles).map(([poolAddress, profile], index) => {
              const poolName = screenedPools.find((p) => p.poolAddress === poolAddress)?.poolName ?? poolAddress.slice(0, 8);
              const removeKey = `remove:${poolAddress}:${profile.scorecardSha256}`;
              return (
                <li key={poolAddress} className={clsx("flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5", index > 0 && "border-t border-line")}>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-[19px] leading-[1.15] font-semibold text-ink">{poolName}</span>
                      <StatusDot tone="sage" colored>Active</StatusDot>
                      <Tag>{profileLabels[profile.profileId]}</Tag>
                    </div>
                    <p className="m-0 text-[14px] text-ink-soft">{profile.title}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {formatOverrides(profile.overrides).map((item) => (
                        <span key={item} className="num rounded-[4px] border border-line bg-ground/70 px-2 py-0.5 font-mono text-[12px] text-ink">
                          {item}
                        </span>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={buttonClass.secondary}
                    disabled={busyKey !== null}
                    aria-busy={busyKey === removeKey || undefined}
                    onClick={() => void mutateProfile(poolAddress, profile.proposalId, profile.scorecardSha256, "remove", poolName)}
                  >
                    {busyKey === removeKey ? "Reverting…" : "Revert to default"}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Approved pool proposals with one-click owner apply / revert */}
      <div className="flex flex-col gap-3">
        <h3 className="m-0 font-display text-[21px] leading-[1.2] font-semibold text-ink">
          Verified pool overrides eligible to apply
        </h3>
        {approved.length === 0 ? (
          <p className="m-0 rounded-[6px] border border-line-strong bg-raised px-5 py-4 text-[14.5px] leading-[1.55] text-ink-soft">
            No candidate in this dossier passed every anti-overfitting gate (720 real train and test candles, distinct
            start-offset stability, single-day jackknife, drawdown tolerance, and depth stress).
            {activeCount === 0 ? " Every pool stays on base owner policy rather than activating fragile overrides." : ""}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col overflow-hidden rounded-[6px] border border-line-strong bg-raised p-0">
            {approved.map((proposal, index) => {
              const installed = activeProfiles[proposal.poolAddress]?.scorecardSha256 === proposal.scorecardSha256;
              const applyKey = `apply:${proposal.poolAddress}:${proposal.scorecardSha256}`;
              const removeKey = `remove:${proposal.poolAddress}:${proposal.scorecardSha256}`;
              const drawdownDiff = Math.round((proposal.test.candidateMaxDrawdownUsd - proposal.test.defaultMaxDrawdownUsd) * 100) / 100;
              return (
                <li key={`${proposal.poolAddress}:${proposal.proposalId}`} className={clsx("flex flex-col gap-3 px-4 py-4 sm:px-5", index > 0 && "border-t border-line")}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-[20px] leading-[1.15] font-semibold text-ink">{proposal.poolName}</span>
                        <Tag tone="sage">Approved</Tag>
                        <Tag>{profileLabels[proposal.profileId]}</Tag>
                        {installed && <StatusDot tone="sage" colored>Active in policy</StatusDot>}
                      </div>
                      <p className="m-0 text-[15px] font-semibold text-ink">{proposal.title}</p>
                      <p className="m-0 max-w-[74ch] text-[14px] leading-[1.5] text-ink-soft">{proposal.rationale}</p>
                      <div className="mt-0.5 flex flex-wrap gap-1.5">
                        {formatOverrides(proposal.overrides).map((item) => (
                          <span key={item} className="num rounded-[4px] border border-line bg-ground/70 px-2 py-0.5 font-mono text-[12px] text-ink">
                            {item}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {installed ? (
                        <button
                          type="button"
                          className={buttonClass.secondary}
                          disabled={busyKey !== null}
                          aria-busy={busyKey === removeKey || undefined}
                          onClick={() => void mutateProfile(proposal.poolAddress, proposal.proposalId, proposal.scorecardSha256, "remove", proposal.poolName)}
                        >
                          {busyKey === removeKey ? "Reverting…" : "Revert to default"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={clsx(buttonClass.secondary, "gap-1.5")}
                          disabled={busyKey !== null}
                          aria-busy={busyKey === applyKey || undefined}
                          onClick={() => void mutateProfile(proposal.poolAddress, proposal.proposalId, proposal.scorecardSha256, "apply", proposal.poolName)}
                        >
                          <Check aria-hidden className="size-4 text-green" />
                          {busyKey === applyKey ? "Applying…" : "Apply verified profile"}
                        </button>
                      )}
                    </div>
                  </div>

                  <dl className="num m-0 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-[13.5px] sm:grid-cols-5">
                    <Metric label="Train (60%) vs default"><Money value={proposal.trainDeltaVsDefaultUsd} /></Metric>
                    <Metric label="Test OOS (40%) vs default"><Money value={proposal.testDeltaVsDefaultUsd} /></Metric>
                    <Metric label="Full period vs default"><Money value={proposal.full.deltaVsDefaultUsd} /></Metric>
                    <Metric label="Start offsets">
                      <span className="font-semibold text-ink">{proposal.positiveOffsets}/7 positive ({proposal.distinctOffsetOutcomes} distinct)</span>
                      <span className="text-muted"> · med <Money value={proposal.medianOffsetDeltaUsd} /></span>
                    </Metric>
                    <Metric label="Ex-best-day test Δ">
                      <Money value={proposal.exBestDayDeltaUsd} />
                      <span className="text-muted"> · dd {usd(drawdownDiff, { signed: true })}</span>
                    </Metric>
                  </dl>

                  {proposal.syntheticOffsetStarts > 0 && (
                    <p className="m-0 flex items-start gap-2 text-[13px] leading-[1.45] text-amber">
                      <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                      <span>
                        Note: {proposal.syntheticOffsetStarts} of 7 test start offsets fell on synthetic carried-forward hours.
                      </span>
                    </p>
                  )}

                  <Disclosure summary={`Verification gates (${proposal.gates.length}) and hash`}>
                    <div className="flex flex-col gap-2 text-[13.5px]">
                      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                        {proposal.gates.map((gate) => (
                          <li key={gate.id} className="flex flex-wrap items-baseline gap-x-2 text-ink-soft">
                            <StatusDot tone={gate.passed ? "sage" : "rose"} colored>{gateLabels[gate.id] ?? gate.id}</StatusDot>
                            <span className="num">{gate.details}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="m-0 font-mono text-[12px] text-muted">
                        Scorecard sha256 {proposal.scorecardSha256.slice(0, 20)}… · {integer(proposal.realTrainBars)} real train / {integer(proposal.realTestBars)} real test bars · {proposal.changedDecisions} changed decisions
                      </p>
                    </div>
                  </Disclosure>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {dossier.omittedHypotheses.length > 0 && (
        <div className="flex flex-col gap-2 rounded-[6px] border border-line-strong bg-raised px-4 py-3.5 sm:px-5">
          <FigureLabel>Blocked by owner safety bounds before replay ({dossier.omittedHypotheses.length})</FigureLabel>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px] text-ink-soft">
            {dossier.omittedHypotheses.map((item) => (
              <li key={item.proposalId}>
                <span className="font-semibold text-ink">{hypothesisTitles[item.proposalId] ?? item.proposalId}:</span>{" "}
                {item.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Honestly rejected portfolio-wide hypotheses */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="m-0 font-display text-[21px] leading-[1.2] font-semibold text-ink">
            Portfolio-wide hypotheses tested and rejected
          </h3>
          <p className="m-0 max-w-[74ch] text-[14.5px] leading-[1.5] text-ink-soft">
            Each uniform portfolio hypothesis failed one or more strict verification gates: range widening, 48h cooldown,
            and 96h lookback failed held-out edge or train consistency, while drought-handling variants failed the $100
            per-pool drawdown tolerance or 0.25×/4× depth stress tests.
          </p>
        </div>
        <div className="overflow-hidden rounded-[6px] border border-line-strong bg-raised">
          <div role="region" aria-label="Portfolio-wide hypotheses" tabIndex={0} className="scroll-quiet overflow-x-auto">
            <table className="num w-full min-w-[780px] border-collapse text-[14px]">
              <thead>
                <tr className="border-b border-line-strong text-left text-[12px] tracking-[0.06em] text-muted uppercase">
                  <th className="py-3 pr-4 pl-4 font-semibold sm:pl-5">Hypothesis</th>
                  <th className="py-3 pr-4 text-right font-semibold">Train Δ</th>
                  <th className="py-3 pr-4 text-right font-semibold">Test OOS Δ</th>
                  <th className="py-3 pr-4 text-right font-semibold">Full Δ</th>
                  <th className="py-3 pr-4 text-right font-semibold">Offsets</th>
                  <th className="py-3 pr-4 font-semibold sm:pr-5">Failed gates</th>
                </tr>
              </thead>
              <tbody>
                {dossier.portfolio.map((row: PortfolioHypothesis) => {
                  const id = row.proposalId ?? "unknown";
                  const failed = row.gates.filter((g) => !g.passed);
                  const meta = verdictMeta(row.verdict);
                  return (
                    <tr key={id} className="border-t border-line first:border-t-0 hover:bg-wash">
                      <td className="py-3 pr-4 pl-4 sm:pl-5">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{hypothesisTitles[id] ?? id}</span>
                          <Tag tone={meta.tone}>{meta.label}</Tag>
                        </span>
                      </td>
                      <td className="py-3 pr-4 text-right"><Money value={row.trainDeltaVsDefaultUsd} /></td>
                      <td className="py-3 pr-4 text-right"><Money value={row.testDeltaVsDefaultUsd} /></td>
                      <td className="py-3 pr-4 text-right"><Money value={row.fullDeltaVsDefaultUsd} /></td>
                      <td className="py-3 pr-4 text-right text-ink">{row.positiveOffsets}/7</td>
                      <td className="py-3 pr-4 text-ink-soft sm:pr-5">
                        {failed.length ? failed.map((g) => gateLabels[g.id] ?? g.id).join(", ") : "All passed"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Collapsible deep details: Pool screening matrix + all 66 pool scorecards + assumptions */}
      <div className="flex flex-col">
        <Disclosure summary={`Pool discovery and screening rubric (${screenedPools.length} tracked pools)`}>
          <div className="flex flex-col gap-3">
            <div className="overflow-hidden rounded-[6px] border border-line-strong bg-raised">
              <div role="region" aria-label="Screened Meteora pools" tabIndex={0} className="scroll-quiet overflow-x-auto">
                <table className="num w-full min-w-[880px] border-collapse text-[14px]">
                  <thead>
                    <tr className="border-b border-line-strong text-left text-[12px] tracking-[0.06em] text-muted uppercase">
                      <th className="py-3 pr-4 pl-4 font-semibold sm:pl-5">Pool</th>
                      <th className="py-3 pr-4 font-semibold">Tier</th>
                      <th className="py-3 pr-4 text-right font-semibold">Score</th>
                      <th className="py-3 pr-4 text-right font-semibold">30d Fee/LVR</th>
                      <th className="py-3 pr-4 text-right font-semibold">Exit cap (100bp)</th>
                      <th className="py-3 pr-4 text-right font-semibold">Rec. size</th>
                      <th className="py-3 pr-4 font-semibold sm:pr-5">Risk flags</th>
                    </tr>
                  </thead>
                  <tbody>
                    {screenedPools.map((pool) => {
                      const tier = tierMeta(pool.tier);
                      return (
                        <tr key={pool.poolAddress} className="border-t border-line first:border-t-0 hover:bg-wash">
                          <td className="py-3 pr-4 pl-4 sm:pl-5">
                            <span className="flex flex-col gap-0.5">
                              <span className="font-semibold text-ink">{pool.poolName}</span>
                              <span className="text-[12.5px] text-muted">
                                {profileLabels[pool.profile]} · {pool.liquidityEventsSupported ? "DLMM Pro events" : "Classic DLMM"} · {pct(pool.realCandleCoveragePct, { digits: 0 })} real candles
                              </span>
                            </span>
                          </td>
                          <td className="py-3 pr-4"><Tag tone={tier.tone}>{tier.label}</Tag></td>
                          <td className="py-3 pr-4 text-right font-semibold text-ink">{pool.score}/100</td>
                          <td className="py-3 pr-4 text-right text-ink">{pool.feeToLvrRatio === null ? "—" : `${pool.feeToLvrRatio.toFixed(2)}×`}</td>
                          <td className="py-3 pr-4 text-right text-ink">{usdCompact(pool.exitCapacityUsd)}</td>
                          <td className="py-3 pr-4 text-right text-ink">{pool.recommendedCapitalUsd > 0 ? usd(pool.recommendedCapitalUsd, { whole: true }) : "$0"}</td>
                          <td className="py-3 pr-4 text-[13px] text-ink-soft sm:pr-5">
                            {pool.flags.length ? pool.flags.map((f) => flagLabels[f] ?? f).join(" · ") : "None"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <CoinGeckoCredit extra=" · Screening uses trailing 30-day base fees (excluding dynamic fees), quadratic LVR, and Meteora pool configs." />
          </div>
        </Disclosure>

        <Disclosure summary={`All ${dossier.proposals.length} evaluated pool scorecards (including rejected and insufficient samples)`}>
          <div className="flex flex-col gap-3">
            <label className="relative w-full sm:w-fit">
              <span className="sr-only">Filter scorecards by pool</span>
              <select
                value={selectedPool}
                onChange={(event) => setSelectedPool(event.target.value)}
                className={clsx(selectClass, "w-full sm:w-[260px]")}
              >
                <option value="all">All pools ({dossier.proposals.length})</option>
                {screenedPools.map((p) => (
                  <option key={p.poolAddress} value={p.poolAddress}>{p.poolName}</option>
                ))}
              </select>
              <SelectChevron />
            </label>
            <div className="overflow-hidden rounded-[6px] border border-line-strong bg-raised">
              <div role="region" aria-label="All pool strategy scorecards" tabIndex={0} className="scroll-quiet max-h-[420px] overflow-auto">
                <table className="num w-full min-w-[780px] border-collapse text-[13.5px]">
                  <thead>
                    <tr className="border-b border-line-strong text-left text-[12px] tracking-[0.06em] text-muted uppercase">
                      <th className="py-2.5 pr-3 pl-4 font-semibold">Pool</th>
                      <th className="py-2.5 pr-3 font-semibold">Hypothesis</th>
                      <th className="py-2.5 pr-3 font-semibold">Verdict</th>
                      <th className="py-2.5 pr-3 text-right font-semibold">Train Δ</th>
                      <th className="py-2.5 pr-3 text-right font-semibold">Test Δ</th>
                      <th className="py-2.5 pr-3 text-right font-semibold">Real test h</th>
                      <th className="py-2.5 pr-4 font-semibold">Blocking gate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredProposals.map((item) => {
                      const meta = verdictMeta(item.verdict);
                      const firstFail = item.gates.find((g) => !g.passed);
                      return (
                        <tr key={`${item.poolAddress}:${item.proposalId}`} className="border-t border-line first:border-t-0">
                          <td className="py-2.5 pr-3 pl-4 font-semibold whitespace-nowrap text-ink">{item.poolName}</td>
                          <td className="py-2.5 pr-3 text-ink-soft">{hypothesisTitles[item.proposalId] ?? item.title}</td>
                          <td className="py-2.5 pr-3"><Tag tone={meta.tone}>{meta.label}</Tag></td>
                          <td className="py-2.5 pr-3 text-right"><Money value={item.trainDeltaVsDefaultUsd} /></td>
                          <td className="py-2.5 pr-3 text-right"><Money value={item.testDeltaVsDefaultUsd} /></td>
                          <td className="py-2.5 pr-3 text-right text-ink-soft">{integer(item.realTestBars)}</td>
                          <td className="py-2.5 pr-4 text-[12.5px] text-muted">{firstFail ? `${gateLabels[firstFail.id] ?? firstFail.id}: ${firstFail.details}` : "Passed"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </Disclosure>

        <Disclosure summary={`Walk-forward verification rules (${dossier.assumptions.length})`}>
          <ol className="m-0 flex max-w-[74ch] flex-col gap-2 pl-5 text-[14px] leading-[1.5] text-ink-soft marker:text-muted">
            {dossier.assumptions.map((line) => <li key={line}>{line}</li>)}
          </ol>
        </Disclosure>
      </div>
    </section>
  );
}

function SummaryCell({ label, value, children, className }: { label: string; value: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex min-w-0 flex-col gap-1.5 px-3.5 py-4 sm:px-6 sm:py-5", className)}>
      <FigureLabel>{label}</FigureLabel>
      <div className="num font-serif text-[22px] leading-[1.15] font-medium tracking-[-0.01em] text-ink sm:text-[26px]">{value}</div>
      <div className="text-[13.5px] leading-[1.4] text-ink-soft">{children}</div>
    </div>
  );
}

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[12px] font-semibold tracking-[0.04em] text-muted uppercase">{label}</dt>
      <dd className="m-0 font-serif text-[15px] font-medium text-ink">{children}</dd>
    </div>
  );
}
