import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldEventLoop } from "node:timers/promises";
import type { SnapshotManifest } from "../../scripts/fetch-snapshot";
import type { AgentStatus } from "../engine/agent";
import { halfWidthPctOf } from "../engine/lp-math";
import { BRAND } from "../lib/brand";
import { getUsMarketSession } from "../lib/market-hours";
import { TRACKED_POOLS } from "../lib/pools";
import type { AgentActionKind, ApprovedStrategyProfile, PoolDescriptor } from "../lib/types";
import {
  auditDecisions, buildFrames, buildSolUsdIndex, loadSnapshot, replayPool, type AuditEntry, type ReplayResults,
} from "../replay/runner";
import { getProposalOwner, isLiveTradingEnabled, isPrivySignerConfigured } from "../solana/privy";
import { RuntimeInputError, runtimeStore } from "./runtime-store";
import { getStrategistDossier } from "./strategist";
import { getStrategistProviderStatus } from "./strategist-llm";

const replayDir = path.resolve("data/replay/v1");
const snapshotDir = path.resolve("data/snapshots/v1");
const readJson = async <T>(file: string) => JSON.parse(await fs.readFile(file, "utf8")) as T;

interface ValidationReport {
  passed: boolean;
  snapshotGeneratedAt: string;
  payloadBytes: number;
  pools: Record<string, unknown>;
  equities: Record<string, unknown>;
}

let artifacts: Promise<{
  replay: ReplayResults;
  snapshotManifest: SnapshotManifest;
  validationSummary: ReturnType<typeof validationSummary>;
}> | undefined;

function validationSummary(report: ValidationReport) {
  return {
    passed: report.passed,
    snapshotGeneratedAt: report.snapshotGeneratedAt,
    payloadBytes: report.payloadBytes,
    poolCount: Object.keys(report.pools).length,
    equityCount: Object.keys(report.equities).length,
  };
}

function loadArtifacts() {
  artifacts ??= Promise.all([
    readJson<ReplayResults>(path.join(replayDir, "results.json")),
    readJson<SnapshotManifest>(path.join(snapshotDir, "manifest.json")),
    readJson<ValidationReport>(path.join(snapshotDir, "validation-report.json")),
  ]).then(([replay, snapshotManifest, report]) => ({
    replay, snapshotManifest, validationSummary: validationSummary(report),
  })).catch((error: unknown) => {
    artifacts = undefined;
    throw error;
  });
  return artifacts;
}

export async function getScorecard() {
  const { replay, snapshotManifest, validationSummary } = await loadArtifacts();
  return { ...replay, snapshotManifest, validationSummary };
}

export async function getOverview() {
  const { replay, snapshotManifest, validationSummary } = await loadArtifacts();
  const runtime = runtimeStore.readState();
  const totals = replay.pools.reduce((sum, pool) => ({
    feesUsd: sum.feesUsd + pool.feesUsd,
    impermanentLossUsd: sum.impermanentLossUsd + pool.impermanentLossUsd,
    swapCostsUsd: sum.swapCostsUsd + pool.swapCostsUsd,
    agentPnlUsd: sum.agentPnlUsd + pool.agentPnlUsd,
    holdPnlUsd: sum.holdPnlUsd + pool.holdPnlUsd,
    staticRangePnlUsd: sum.staticRangePnlUsd + pool.staticRangePnlUsd,
  }), { feesUsd: 0, impermanentLossUsd: 0, swapCostsUsd: 0, agentPnlUsd: 0, holdPnlUsd: 0, staticRangePnlUsd: 0 });
  return {
    brand: BRAND,
    marketSession: getUsMarketSession(Date.now()),
    execution: {
      allowTokenizedStocksLive: runtimeStore.readPolicy().allowTokenizedStocksLive,
      liveTradingEnabled: isLiveTradingEnabled(),
      privyConfigured: isPrivySignerConfigured(),
      ownerConfigured: Boolean(getProposalOwner()),
    },
    snapshot: {
      ...replay.snapshot,
      poolCount: snapshotManifest.poolCount,
      totalBytes: snapshotManifest.totalBytes,
      validationPassed: validationSummary.passed,
    },
    replay: {
      generatedAt: replay.generatedAt,
      poolCount: replay.pools.length,
      ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Number(value.toFixed(2))])),
      weekendGap: replay.weekendGapReport.aggregate,
      audit: replay.mistakesAudit.counts,
    },
    runtime: {
      updatedAt: runtime.updatedAt,
      poolCount: TRACKED_POOLS.length,
      checkedPools: Object.keys(runtime.markets).length,
      activePositions: Object.values(runtime.positions).filter(({ status }) => status === "active").length,
      receiptCount: runtimeStore.readReceipts().length,
    },
  };
}

export interface LivePosition extends PoolDescriptor {
  status: AgentStatus | "unchecked";
  source: "live";
  ts: number | null;
  currentPrice: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  quoteUsd: number | null;
  usdClose: number | null;
  lowerPrice: number | null;
  upperPrice: number | null;
  lowerBinId: number | null;
  upperBinId: number | null;
  halfWidthPct: number | null;
  distanceToEdgePct: number | null;
  deployedUsd: number | null;
  observedOnChain: boolean;
  stockSpreadPct: number | null;
  lastRegularCloseUsd: number | null;
  liquidityEventsSupported: boolean;
  complianceMode: "paused" | "eligible";
  strategyProfile: ApprovedStrategyProfile | null;
}

export async function getPositions() {
  const runtime = runtimeStore.readState();
  const policy = runtimeStore.readPolicy();
  const positions = TRACKED_POOLS.map((pool): LivePosition => {
    const market = runtime.markets[pool.address];
    const state = market && runtime.positions[pool.address];
    const range = state?.position;
    const currentPrice = market?.currentPrice ?? null;
    const candle = market?.evidence.find((item) => item.label === "ohlcv_hour")?.values;
    const lowerPrice = range?.lowerPrice ?? null;
    const upperPrice = range?.upperPrice ?? null;
    return {
      ...pool, source: "live", status: market ? state?.status ?? "idle" : "unchecked",
      volume24hUsd: typeof candle?.trailing24hVolumeUsd === "number" ? candle.trailing24hVolumeUsd : null,
      change24hPct: !candle?.synthetic && typeof candle?.change24hPct === "number" ? candle.change24hPct : null,
      ts: market?.ts ?? null, currentPrice, quoteUsd: market?.quoteUsd ?? null, usdClose: market?.usdClose ?? null,
      lowerPrice, upperPrice, lowerBinId: range?.lowerBinId ?? null, upperBinId: range?.upperBinId ?? null,
      halfWidthPct: lowerPrice !== null && upperPrice !== null ? halfWidthPctOf(lowerPrice, upperPrice) : null,
      distanceToEdgePct: currentPrice && lowerPrice !== null && upperPrice !== null
        ? 100 * Math.min(currentPrice - lowerPrice, upperPrice - currentPrice) / currentPrice : null,
      observedOnChain: market?.evidence.some((item) => item.label === "owner_position") ?? false,
      deployedUsd: state?.status === "active" ? range?.entryValueUsd ?? null : null,
      stockSpreadPct: market?.stockSpreadPct ?? null, lastRegularCloseUsd: market?.lastRegularCloseUsd ?? null,
      liquidityEventsSupported: market?.liquidityEventsSupported ?? false,
      complianceMode: pool.assetClass === "tokenized_stock" && !policy.allowTokenizedStocksLive ? "paused" : "eligible",
      strategyProfile: policy.strategyProfiles?.[pool.address] ?? null,
    };
  });
  return { positions, updatedAt: runtime.updatedAt };
}

export function getStrategistView() {
  return {
    dossier: getStrategistDossier(),
    providerStatus: getStrategistProviderStatus(),
    activeProfiles: runtimeStore.readPolicy().strategyProfiles ?? {},
  };
}

let replayAudits: Promise<Map<string, AuditEntry>> | undefined;

function loadReplayAudits(replay: ReplayResults) {
  replayAudits ??= (async () => {
    // The scorecard stores audit highlights. Rebuild the complete receipt index only for outcome queries.
    await yieldEventLoop();
    const snapshot = loadSnapshot(snapshotDir);
    if (snapshot.manifestSha256 !== replay.snapshot.manifestSha256) throw new Error("Replay snapshot hash mismatch");
    const solPrices = buildSolUsdIndex(snapshot.pools);
    const entries = new Map<string, AuditEntry>();
    for (const pool of snapshot.pools) {
      await yieldEventLoop();
      const result = replayPool(buildFrames(snapshot, pool, solPrices), replay.policy);
      for (const entry of auditDecisions(result, replay.policy)) entries.set(entry.receiptId, entry);
    }
    return entries;
  })().catch((error: unknown) => {
    replayAudits = undefined;
    throw error;
  });
  return replayAudits;
}

const receiptActions: readonly AgentActionKind[] = [
  "open", "hold", "recenter", "widen_pre_close", "park_weekend", "park_session", "reenter_open", "exit_danger", "skip_policy", "close",
];

export async function getReceipts(query: URLSearchParams) {
  const source = query.get("source") ?? "runtime";
  const pool = query.get("pool");
  const action = query.get("action");
  const id = query.get("id");
  const outcome = query.get("outcome") ?? "all";
  const limitParam = query.get("limit") ?? "50";
  const limit = Number(limitParam);
  if (!["all", "runtime", "replay"].includes(source)) throw new RuntimeInputError("Invalid receipt source.");
  if (pool && !TRACKED_POOLS.some(({ address }) => address === pool)) throw new RuntimeInputError("Unknown receipt pool.");
  if (action && !receiptActions.some((kind) => kind === action)) throw new RuntimeInputError("Invalid receipt action.");
  if (!["all", "wins", "mistakes", "danger", "market_hours"].includes(outcome)) throw new RuntimeInputError("Invalid receipt outcome.");
  if (!/^\d+$/.test(limitParam) || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new RuntimeInputError("Receipt limit must be between 1 and 500.");
  }

  let replayReceipts: Array<ReplayResults["pools"][number]["receipts"][number] & {
    source: "replay";
    audit: AuditEntry | null;
  }> = [];
  if (source !== "runtime") {
    const { replay } = await loadArtifacts();
    const auditById = outcome === "wins" || outcome === "mistakes"
      ? await loadReplayAudits(replay)
      : new Map([
        ...replay.mistakesAudit.topWins, ...replay.mistakesAudit.worstMistakes, ...replay.mistakesAudit.falseExits,
      ].map((audit) => [audit.receiptId, audit]));
    replayReceipts = replay.pools.flatMap((p) =>
      p.receipts.map((receipt) => ({ ...receipt, source: "replay", audit: auditById.get(receipt.id) ?? null })),
    );
  }
  const runtimeReceipts = source === "replay" ? [] : runtimeStore.readReceipts().map((receipt) =>
    ({ ...receipt, source: "runtime" as const, audit: null }),
  );
  const matches = [...replayReceipts, ...runtimeReceipts].filter((receipt) => {
    if (pool && receipt.poolAddress !== pool || action && receipt.action.kind !== action || id && receipt.id !== id) return false;
    switch (outcome) {
      case "wins": return (receipt.audit?.benefitUsd ?? 0) > 0;
      case "mistakes": return (receipt.audit?.benefitUsd ?? 0) < 0;
      case "danger": return receipt.action.kind === "exit_danger";
      case "market_hours": return ["park_weekend", "park_session", "reenter_open", "widen_pre_close"].includes(receipt.action.kind) ||
        receipt.memo.split("|")[6] === "reopen_narrow";
      default: return true;
    }
  }).sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id));
  return { receipts: matches.slice(0, limit), total: matches.length };
}
