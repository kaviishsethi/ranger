import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldEventLoop } from "node:timers/promises";
import type { SnapshotEquity, SnapshotManifest, SnapshotPool } from "../../scripts/fetch-snapshot";
import { halfWidthPctOf } from "../engine/lp-math";
import { BRAND } from "../lib/brand";
import { getUsMarketSession } from "../lib/market-hours";
import { TRACKED_POOLS } from "../lib/pools";
import type { AgentActionKind } from "../lib/types";
import {
  auditDecisions, buildFrames, buildSolUsdIndex, loadSnapshot, replayPool, type AuditEntry, type ReplayResults,
} from "../replay/runner";
import { getLastRegularCloseAt } from "./equity-ref";
import { isLiveTradingEnabled, isPrivySignerConfigured } from "../solana/privy";
import { RuntimeInputError, runtimeStore } from "./runtime-store";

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
      poolCount: Object.keys(runtime.positions).length,
      activePositions: Object.values(runtime.positions).filter(({ status }) => status === "active").length,
      receiptCount: runtimeStore.readReceipts().length,
    },
  };
}

let replayMarkets: Promise<Map<string, Awaited<ReturnType<typeof readReplayMarket>>>> | undefined;

async function readReplayMarket(result: ReplayResults["pools"][number], equity: Map<string, Promise<SnapshotEquity>>) {
  const { pool, toTs } = result;
  const snapshot = await readJson<SnapshotPool>(path.join(snapshotDir, "pools", `${pool.address}.json`));
  const pair = snapshot.ohlcvPair?.findLast((bar) => bar.ts + 3600 <= toTs && bar.close > 0);
  const usd = snapshot.ohlcvUsd.findLast((bar) => bar.ts + 3600 <= toTs && bar.close > 0 &&
    (pool.pairInUsd || pair?.ts === bar.ts));
  const lastRegularClose = pool.equityTicker && equity.get(pool.equityTicker);
  const equityClose = lastRegularClose ? getLastRegularCloseAt((await lastRegularClose).data, toTs)?.close ?? null : null;
  const usdClose = usd?.close ?? null;
  const currentPrice = pool.pairInUsd ? usdClose : pair?.close ?? null;
  return {
    ts: toTs, currentPrice,
    quoteUsd: usdClose !== null && currentPrice !== null ? usdClose / currentPrice : null,
    usdClose, lastRegularCloseUsd: equityClose,
    stockSpreadPct: equityClose && usdClose !== null ? 100 * (usdClose / equityClose - 1) : null,
    liquidityEventsSupported: result.liquidityEventsSupported,
  };
}

function loadReplayMarkets(replay: ReplayResults) {
  if (!replayMarkets) {
    const equity = new Map<string, Promise<SnapshotEquity>>();
    for (const { pool } of replay.pools) {
      if (pool.equityTicker && !equity.has(pool.equityTicker)) {
        equity.set(pool.equityTicker, readJson<SnapshotEquity>(path.join(snapshotDir, "equities", `${pool.equityTicker}.json`)));
      }
    }
    const entries: [string, Awaited<ReturnType<typeof readReplayMarket>>][] = [];
    // Observe the same immutable files as replay. Load pool files one at a time.
    replayMarkets = (async () => {
      for (const result of replay.pools) entries.push([result.pool.address, await readReplayMarket(result, equity)]);
      return new Map(entries);
    })().catch((error: unknown) => {
      replayMarkets = undefined;
      throw error;
    });
  }
  return replayMarkets;
}

export async function getPositions() {
  const [{ replay }, runtime] = await Promise.all([loadArtifacts(), Promise.resolve(runtimeStore.readState())]);
  const policy = runtimeStore.readPolicy();
  const replayMarketByPool = await loadReplayMarkets(replay);
  const resultByPool = new Map(replay.pools.map((item) => [item.pool.address, item]));
  const positions = TRACKED_POOLS.map((pool) => {
    const result = resultByPool.get(pool.address)!;
    const { receipts, equityCurve, weekendGaps, pool: _pool, ...replayStats } = result;
    void [equityCurve, weekendGaps, _pool];
    const replayMarket = replayMarketByPool.get(pool.address)!;
    const replayAction = result.finalStatus === "active"
      ? receipts.findLast(({ action }) => "lowerBinId" in action)?.action : undefined;
    const replayRange = replayAction && "lowerBinId" in replayAction ? {
      lowerPrice: replayAction.lowerPrice, upperPrice: replayAction.upperPrice,
      lowerBinId: replayAction.lowerBinId, upperBinId: replayAction.upperBinId,
    } : null;
    const state = runtime.positions[pool.address];
    const market = runtime.markets[pool.address] ?? replayMarket;
    const range = state ? state.position : replayRange;
    const { currentPrice, ts, quoteUsd, usdClose, lastRegularCloseUsd, stockSpreadPct, liquidityEventsSupported } = market;
    const lowerPrice = range?.lowerPrice ?? null;
    const upperPrice = range?.upperPrice ?? null;
    const complianceMode: "sim_replay_only" | "eligible" =
      pool.assetClass === "tokenized_stock" && !policy.allowTokenizedStocksLive ? "sim_replay_only" : "eligible";
    return {
      ...pool, status: state?.status ?? result.finalStatus, source: state ? "runtime" : "replay", ts,
      currentPrice, quoteUsd, usdClose, lowerPrice, upperPrice, lowerBinId: range?.lowerBinId ?? null,
      upperBinId: range?.upperBinId ?? null, liquidityEventsSupported, stockSpreadPct, lastRegularCloseUsd,
      halfWidthPct: lowerPrice !== null && upperPrice !== null ? halfWidthPctOf(lowerPrice, upperPrice) : null,
      distanceToEdgePct: currentPrice && lowerPrice !== null && upperPrice !== null
        ? 100 * Math.min(currentPrice - lowerPrice, upperPrice - currentPrice) / currentPrice : null,
      complianceMode,
      // Capital at entry of the range held now (runtime position, else the replay's last open), for the Positions ledger.
      deployedUsd: state
        ? state.status === "active" ? state.position?.entryValueUsd ?? null : null
        : replayAction && "capitalUsd" in replayAction ? replayAction.capitalUsd : null,
      replayState: { ...replayMarket, status: result.finalStatus, range: replayRange },
      replayStats,
    };
  });
  return { positions, updatedAt: runtime.updatedAt };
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
  "open", "hold", "recenter", "widen_pre_close", "park_weekend", "reenter_open", "exit_danger", "skip_policy", "close",
];

export async function getReceipts(query: URLSearchParams) {
  const source = query.get("source") ?? "all";
  const pool = query.get("pool");
  const action = query.get("action");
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
    if (pool && receipt.poolAddress !== pool || action && receipt.action.kind !== action) return false;
    switch (outcome) {
      case "wins": return (receipt.audit?.benefitUsd ?? 0) > 0;
      case "mistakes": return (receipt.audit?.benefitUsd ?? 0) < 0;
      case "danger": return receipt.action.kind === "exit_danger";
      case "market_hours": return ["park_weekend", "reenter_open", "widen_pre_close"].includes(receipt.action.kind) ||
        receipt.memo.split("|")[6] === "reopen_narrow";
      default: return true;
    }
  }).sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id));
  return { receipts: matches.slice(0, limit), total: matches.length };
}
