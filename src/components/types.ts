// Dashboard view types, derived from the server contracts so a backend change surfaces as a type error here.
import type { getOverview, getPositions, getReceipts, getScorecard, getStrategistView } from "@/server/dashboard-data";
import type { runAgentCycle } from "@/server/agent-runner";
import type { PolicyConfig } from "@/lib/types";

export type Overview = Awaited<ReturnType<typeof getOverview>>;
export type PositionsPayload = Awaited<ReturnType<typeof getPositions>>;
export type Position = PositionsPayload["positions"][number];
export type ReceiptsPayload = Awaited<ReturnType<typeof getReceipts>>;
export type Receipt = ReceiptsPayload["receipts"][number];
export type RunResult = Awaited<ReturnType<typeof runAgentCycle>>;
export type Policy = PolicyConfig;
export type StrategistPayload = ReturnType<typeof getStrategistView>;
export type StrategistDossier = NonNullable<StrategistPayload["dossier"]>;
export type StrategistProposal = StrategistDossier["proposals"][number];
export type PortfolioHypothesis = StrategistDossier["portfolio"][number];
export type ScreenedPool = StrategistDossier["screening"]["pools"][number];
type FullScorecard = Awaited<ReturnType<typeof getScorecard>>;
export type AuditEntry = FullScorecard["mistakesAudit"]["topWins"][number];
export type WeekendAggregate = FullScorecard["weekendGapReport"]["aggregate"];

/**
 * The scorecard without per-receipt detail. results.json is 1.4 MB because it carries every receipt; the Scorecard
 * reads only totals, curves and the audit highlights, and the Receipts view pages receipts from /api/receipts.
 */
export function trimScorecard(full: FullScorecard) {
  const { weekendGapReport, mistakesAudit } = full;
  return {
    generatedAt: full.generatedAt,
    snapshot: full.snapshot,
    validationPassed: full.validationSummary.passed,
    assumptions: full.assumptions,
    dataNotes: full.dataNotes,
    startCapitalUsd: full.policy.maxCapitalPerPoolUsd,
    pools: full.pools.map((pool) => {
      const { receipts, weekendGaps, ...rest } = pool;
      void receipts;
      void weekendGaps;
      return rest;
    }),
    weekendGapReport: {
      definition: weekendGapReport.definition,
      aggregate: weekendGapReport.aggregate,
      aggregateWhileAgentDeployed: weekendGapReport.aggregateWhileAgentDeployed,
      perPool: weekendGapReport.perPool,
      historyDisclosure: weekendGapReport.historyDisclosure,
    },
    mistakesAudit: {
      method: mistakesAudit.method,
      counts: mistakesAudit.counts,
      netBenefitUsd: mistakesAudit.netBenefitUsd,
      worstMistakes: mistakesAudit.worstMistakes,
      topWins: mistakesAudit.topWins,
    },
  };
}

export type Scorecard = ReturnType<typeof trimScorecard>;
export type ScorecardPool = Scorecard["pools"][number];
