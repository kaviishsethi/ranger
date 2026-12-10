import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SOL_USD_REF_POOL, TRACKED_POOLS } from "../src/lib/pools";
import type { PriceBar, SourceProvenance } from "../src/lib/types";
import { getLastRegularCloseAt } from "../src/server/equity-ref";
import type { TokenOhlcvBar } from "../src/server/coingecko";
import type { SnapshotEquity, SnapshotManifest, SnapshotPool } from "./fetch-snapshot";

const snapshot = path.resolve("data/snapshots/v1");
const cap = 50 * 1024 * 1024;
const reportFile = "validation-report.json";
const hour = 3600;
const day = 24 * hour;
const unitTolerancePct = 2.5;
const minimumMatchPct = 95;
const minimumUnitSamples = 24;
const unitPoolNames = new Set(["cbBTC / SOL", "NVDAx / SOL", "TSLAx / SOL", "AMZNx / SOL"]);

interface Coverage {
  barCount: number;
  dateRange: [string, string] | null;
}

interface UnitAudit {
  comparedBars: number;
  matchingBars: number;
  matchPct: number;
  medianErrorPct: number | null;
  p95ErrorPct: number | null;
  maximumErrorPct: number | null;
  passed: boolean;
}

interface Outlier {
  timestamp: string;
  poolCloseUsd: number;
  refCloseUsd: number;
  refBarTimestamp: string;
  spreadPct: number;
  barVolumeUsd: number;
  classification: string;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function iso(ts: number) {
  return new Date(ts * 1000).toISOString();
}

function nonnegative(value: number) {
  return Number.isFinite(value) && value >= 0;
}

function assertProvenance(source: SourceProvenance, label: string) {
  check(typeof source?.endpoint === "string" && source.endpoint.startsWith("https://") &&
    Number.isFinite(Date.parse(source.fetchedAt)), `${label} has invalid provenance`);
}

function integrityIndex() {
  const manifestPath = path.join(snapshot, "manifest.json");
  check(fs.lstatSync(manifestPath).isFile(), "manifest.json must be a regular file");
  const manifestBytes = fs.statSync(manifestPath).size;
  check(manifestBytes < cap, "Manifest exceeds the snapshot size budget");
  const manifest: SnapshotManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  check(manifest.version === "v1" && Number.isFinite(Date.parse(manifest.generatedAt)), "Invalid snapshot manifest");
  check(manifest.poolCount === 11 && manifest.poolCount === TRACKED_POOLS.length, "Invalid manifest pool count");
  check(Number.isSafeInteger(manifest.totalBytes) && manifest.totalBytes > 0 && manifest.totalBytes < cap,
    "Invalid manifest totalBytes or size exceeds 50 MiB");

  const expected = new Set([
    ...TRACKED_POOLS.map(({ address }) => `pools/${address}.json`),
    ...TRACKED_POOLS.flatMap(({ equityTicker }) => equityTicker ? [`equities/${equityTicker}.json`] : []),
    ...TRACKED_POOLS.flatMap(({ rwaId }) => rwaId ? [`rwas/${rwaId}.json`] : []),
    "insights.json",
  ]);
  const actual = new Set<string>();
  let reportBytes = 0;
  for (const root of fs.readdirSync(snapshot, { withFileTypes: true })) {
    if (root.isDirectory()) {
      check(["pools", "equities", "rwas"].includes(root.name), `Unexpected snapshot directory ${root.name}`);
      for (const entry of fs.readdirSync(path.join(snapshot, root.name), { withFileTypes: true })) {
        check(entry.isFile(), `Invalid snapshot entry ${root.name}/${entry.name}`);
        actual.add(`${root.name}/${entry.name}`);
      }
    } else {
      check(root.isFile(), `Invalid snapshot entry ${root.name}`);
      if (root.name === reportFile) reportBytes = fs.statSync(path.join(snapshot, reportFile)).size;
      else if (root.name !== "manifest.json") actual.add(root.name);
    }
  }

  const listed = Object.keys(manifest.files);
  check(listed.length === expected.size && actual.size === expected.size &&
    listed.every((name) => expected.has(name) && actual.has(name)), "Manifest file inventory does not match the snapshot");

  const contents = new Map<string, unknown>();
  let total = manifestBytes + reportBytes;
  for (const [relativePath, file] of Object.entries(manifest.files)) {
    assertProvenance(file, relativePath);
    check(Number.isSafeInteger(file.rowCount) && file.rowCount >= 0, `${relativePath} has invalid rowCount`);
    const filePath = path.join(snapshot, relativePath);
    const bytes = fs.statSync(filePath).size;
    check(bytes === file.bytes, `${relativePath} byte count mismatch`);
    total += bytes;
    check(total < cap, "On-disk snapshot exceeds 50 MiB");
    const content = fs.readFileSync(filePath);
    check(content.length === file.bytes && createHash("sha256").update(content).digest("hex") === file.sha256,
      `${relativePath} SHA-256 mismatch`);
    contents.set(relativePath, JSON.parse(content.toString("utf8")));
  }
  check(total - manifestBytes - reportBytes === manifest.totalBytes, "Manifest totalBytes does not match the data files");
  return { manifest, contents, bytesWithoutReport: total - reportBytes };
}

function prices<T extends PriceBar>(bars: readonly T[], label: string, volume?: (bar: T) => number): Coverage {
  check(Array.isArray(bars), `${label} candles are missing`);
  let previous = -1;
  for (const bar of bars) {
    check(Number.isSafeInteger(bar.ts) && bar.ts > previous, `${label} has nonascending candle timestamps`);
    check([bar.open, bar.high, bar.low, bar.close].every(nonnegative), `${label} has an invalid price at ${iso(bar.ts)}`);
    check(!volume || nonnegative(volume(bar)), `${label} has invalid volume at ${iso(bar.ts)}`);
    previous = bar.ts;
  }
  return { barCount: bars.length, dateRange: bars.length ? [iso(bars[0].ts), iso(bars[bars.length - 1].ts)] : null };
}

function checkLiquidity(snapshotPool: SnapshotPool) {
  const { pool, liquidityEvents } = snapshotPool;
  assertProvenance(liquidityEvents, `${pool.name} liquidity`);
  const { supported, status, events } = liquidityEvents;
  check(Array.isArray(events), `${pool.name} has invalid liquidity events`);
  if (pool.dex === "meteora-dlmm") {
    check(supported === false && status === 400 && events.length === 0,
      `${pool.name} must record CoinGecko's unsupported classic DLMM response`);
  } else {
    check(supported === true && status === 200 && events.length > 0, `${pool.name} must have real DLMM Pro events`);
    for (const event of events) {
      check((event.kind === "add" || event.kind === "remove") && Number.isSafeInteger(event.blockNumber) &&
        event.blockNumber > 0 && Number.isSafeInteger(event.ts) && event.ts > 0 &&
        /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(event.txHash) && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(event.fromAddress) &&
        [event.volumeUsd, event.baseAmount, event.quoteAmount].every(nonnegative) &&
        event.baseAmount + event.quoteAmount > 0, `${pool.name} has an invalid liquidity event`);
    }
  }
  return { supported, status, eventCount: events.length };
}

function checkTradeWindows(snapshotPool: SnapshotPool) {
  const { pool, trades, sampledTradeWindows } = snapshotPool;
  check(Array.isArray(trades) && trades.length <= 300, `${pool.name} has invalid latest trades`);
  check(Array.isArray(sampledTradeWindows) && sampledTradeWindows.length <= 6, `${pool.name} has too many trade windows`);
  let sampledTradeCount = 0;
  for (const window of sampledTradeWindows) {
    assertProvenance(window, `${pool.name} trade window`);
    check(Number.isSafeInteger(window.fromTs) && window.toTs - window.fromTs === day - 1 &&
      window.trades.length > 0 && window.trades.length <= 100 && typeof window.truncated === "boolean",
    `${pool.name} has an invalid trade window`);
    check(window.trades.every(({ ts }) => ts >= window.fromTs && ts <= window.toTs),
      `${pool.name} has trades outside the sampled window`);
    sampledTradeCount += window.trades.length;
  }
  return { latestTradeCount: trades.length, sampledTradeWindowCount: sampledTradeWindows.length, sampledTradeCount };
}

function verifyUnits({ ohlcvUsd, ohlcvPair }: SnapshotPool, solUsd: ReadonlyMap<number, number>): UnitAudit {
  const pair = new Map(ohlcvPair?.map(({ ts, close }) => [ts, close]));
  const errors = ohlcvUsd.flatMap(({ ts, close }) => {
    const sol = solUsd.get(ts);
    const ratio = pair.get(ts);
    if (sol === undefined || ratio === undefined) return [];
    if (sol <= 0 || ratio <= 0 || close <= 0) return [Infinity];
    return [Math.abs(close / sol / ratio - 1) * 100];
  }).sort((a, b) => a - b);
  const percentile = (fraction: number) => {
    const value = errors[Math.max(0, Math.ceil(errors.length * fraction) - 1)];
    return Number.isFinite(value) ? value : null;
  };
  const matchingBars = errors.filter((error) => error <= unitTolerancePct).length;
  const matchPct = errors.length ? 100 * matchingBars / errors.length : 0;
  return {
    comparedBars: errors.length, matchingBars, matchPct, medianErrorPct: percentile(0.5),
    p95ErrorPct: percentile(0.95), maximumErrorPct: percentile(1),
    passed: errors.length >= minimumUnitSamples && matchPct >= minimumMatchPct,
  };
}

function auditSpreads(snapshotPool: SnapshotPool, equity: SnapshotEquity) {
  const { meta, ohlcvUsd } = snapshotPool;
  const regular = equity.data.filter(({ session }) => session === "regular");
  const createdAt = Date.parse(String(meta.data.attributes.pool_created_at)) / 1000;
  const outliers: Outlier[] = [];
  let comparedBars = 0;
  for (const bar of ohlcvUsd) {
    const ref = getLastRegularCloseAt(regular, bar.ts);
    if (!ref || ref.close <= 0) continue;
    comparedBars++;
    const spreadPct = (bar.close / ref.close - 1) * 100;
    if (Math.abs(spreadPct) < 10) continue;
    let classification = "price dislocation";
    if (bar.ts < createdAt + day) classification = "possible listing effect";
    else if (bar.ts - ref.ts >= 3 * day) classification = "stale reference";
    else if (bar.volumeUsd < 100) classification = "thin-volume close";
    outliers.push({
      timestamp: iso(bar.ts), poolCloseUsd: bar.close, refCloseUsd: ref.close, refBarTimestamp: iso(ref.ts),
      spreadPct, barVolumeUsd: bar.volumeUsd, classification,
    });
  }
  return { comparedBars, barsWithoutReference: ohlcvUsd.length - comparedBars, outliers };
}

function checkManifestRows(manifest: SnapshotManifest, file: string, rowCount: number, source: SourceProvenance) {
  const entry = manifest.files[file];
  check(entry.rowCount === rowCount && entry.endpoint === source.endpoint && entry.fetchedAt === source.fetchedAt,
    `${file} manifest row count or provenance mismatch`);
}

function candleQuery(source: SourceProvenance, currency: "usd" | "token", label: string) {
  assertProvenance(source, label);
  const url = new URL(source.endpoint);
  check(url.searchParams.get("currency") === currency &&
    (currency !== "token" || url.searchParams.get("token") === "base"), `${label} uses the wrong candle units`);
}

function writeReport(report: unknown, bytesWithoutReport: number) {
  const content = JSON.stringify(report, null, 2) + "\n";
  check(bytesWithoutReport + Buffer.byteLength(content) < cap, "Snapshot with validation report would exceed 50 MiB");
  const output = path.join(snapshot, reportFile);
  if (fs.existsSync(output) && fs.readFileSync(output, "utf8") === content) return;
  const temporary = path.join(snapshot, `.${reportFile}.${process.pid}.tmp`);
  fs.writeFileSync(temporary, content, { flag: "wx" });
  try {
    fs.renameSync(temporary, output);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function main() {
  const { manifest, contents, bytesWithoutReport } = integrityIndex();
  const equityFiles = new Map<string, SnapshotEquity>();
  const equities: Record<string, Coverage & { note?: string }> = {};
  for (const ticker of new Set(TRACKED_POOLS.flatMap((pool) => pool.equityTicker ? [pool.equityTicker] : []))) {
    const file = `equities/${ticker}.json`;
    const equity = contents.get(file) as SnapshotEquity;
    assertProvenance(equity, ticker);
    const coverage = prices(equity.data, ticker);
    check(coverage.barCount > 0 || (ticker === "CRCL" && typeof equity.note === "string"),
      `${ticker} equity coverage is missing`);
    const range = coverage.dateRange;
    check(range ? equity.coverage?.oldestIso === range[0] && equity.coverage?.newestIso === range[1] :
      equity.coverage === null, `${ticker} equity coverage metadata mismatch`);
    checkManifestRows(manifest, file, coverage.barCount, equity);
    equities[ticker] = { ...coverage, note: equity.note };
    equityFiles.set(ticker, equity);
  }
  for (const id of new Set(TRACKED_POOLS.flatMap((pool) => pool.rwaId ? [pool.rwaId] : []))) {
    const file = `rwas/${id}.json`;
    const result = contents.get(file) as SourceProvenance & { data: { id: string } };
    check(result.data.id === id, `${file} RWA identity mismatch`);
    checkManifestRows(manifest, file, 1, result);
  }
  const insights = contents.get("insights.json") as SourceProvenance & { data: unknown[] };
  check(Array.isArray(insights.data), "Insights rows are missing");
  checkManifestRows(manifest, "insights.json", insights.data.length, insights);

  const solUsd = new Map<number, number>();
  const reportPools = TRACKED_POOLS.map((pool) => {
    const file = `pools/${pool.address}.json`;
    const stored = contents.get(file) as SnapshotPool;
    check(JSON.stringify(stored.pool) === JSON.stringify(pool), `${pool.name} descriptor mismatch`);
    candleQuery(stored.sources.ohlcvUsd, "usd", pool.name);
    const usd = prices(stored.ohlcvUsd, `${pool.name} USD`, (bar) => bar.volumeUsd);
    check(usd.barCount > 0, `${pool.name} has no USD candles`);
    if (pool.address === SOL_USD_REF_POOL) {
      for (const { ts, close } of stored.ohlcvUsd) solUsd.set(ts, close);
    }
    let pair: Coverage | undefined;
    if (!pool.pairInUsd) {
      check(stored.ohlcvPair && stored.sources.ohlcvPair, `${pool.name} is missing pair candles or provenance`);
      candleQuery(stored.sources.ohlcvPair, "token", pool.name);
      pair = prices(stored.ohlcvPair, `${pool.name} pair`, (bar: TokenOhlcvBar) => bar.volumeToken);
      check(pair.barCount > 0, `${pool.name} has no pair candles`);
    } else check(stored.ohlcvPair === undefined, `${pool.name} has unexpected pair candles`);
    const { fromTs, beforeTs } = stored.candleRange;
    check([...stored.ohlcvUsd, ...(stored.ohlcvPair ?? [])].every(({ ts }) =>
      ts % hour === 0 && ts >= fromTs && ts <= beforeTs), `${pool.name} has candles outside the requested hourly range`);

    const liquidityEvents = checkLiquidity(stored);
    const trades = checkTradeWindows(stored);
    checkManifestRows(manifest, file, usd.barCount + (pair?.barCount ?? 0) + liquidityEvents.eventCount +
      trades.latestTradeCount + trades.sampledTradeCount, stored.meta);
    const unitAudit = unitPoolNames.has(pool.name) ? verifyUnits(stored, solUsd) : undefined;
    const equity = pool.equityTicker ? equityFiles.get(pool.equityTicker) : undefined;
    const spreadAudit = equity ? auditSpreads(stored, equity) : undefined;
    return { address: pool.address, name: pool.name, usd, pair, liquidityEvents, ...trades, unitAudit, spreadAudit };
  });

  const failures = reportPools.filter(({ unitAudit }) => unitAudit && !unitAudit.passed).map(({ name }) => name);
  writeReport({
    version: manifest.version, snapshotGeneratedAt: manifest.generatedAt, payloadBytes: manifest.totalBytes,
    passed: !failures.length, unitTolerancePct, minimumMatchPct, minimumUnitSamples, outlierThresholdPct: 10,
    equities, pools: reportPools,
  }, bytesWithoutReport);

  console.log(`Verified ${Object.keys(manifest.files).length} files · ${manifest.totalBytes.toLocaleString()} data bytes`);
  for (const pool of reportPools) {
    const candles = (series: Coverage) => `${series.barCount} [${series.dateRange?.join(", ")}]`;
    const { liquidityEvents: events, unitAudit: units, spreadAudit: spreads } = pool;
    console.log(`${pool.name} · USD ${candles(pool.usd)}${pool.pair ? ` · pair ${candles(pool.pair)}` : ""} · trades ${pool.latestTradeCount} latest + ${pool.sampledTradeCount} sampled · liquidity ${events.eventCount} (HTTP ${events.status})`);
    if (units) console.log(`  USD/SOL close alignment ${units.matchingBars}/${units.comparedBars} within ${unitTolerancePct}% (${units.matchPct.toFixed(2)}%)`);
    if (spreads) console.log(`  Spread audit ${spreads.outliers.length} outliers across ${spreads.comparedBars} comparisons · ${spreads.barsWithoutReference} bars without equity reference`);
  }
  check(!failures.length, `USD/SOL close alignment failed for ${failures.join(", ")}`);
}

try {
  main();
} catch (error) {
  console.error(`Snapshot validation failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
