import fs from "node:fs";
import path from "node:path";
import { DEFAULT_POLICY } from "../src/engine/policy";
import { runReplay } from "../src/replay/runner";

const snapshotDir = path.resolve("data/snapshots/v1");
const outputDir = path.resolve("data/replay/v1");
const outputFile = path.join(outputDir, "results.json");
const sizeBudget = 3 * 1024 * 1024;

function writeAtomically(file: string, content: string) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content, { flag: "wx" });
  try {
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

const date = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
const usd = (value: number) => `${value < 0 ? "-" : ""}$${Math.abs(value).toFixed(0)}`;

function main() {
  const results = runReplay(snapshotDir, { ...DEFAULT_POLICY });
  const content = JSON.stringify(results) + "\n";
  const bytes = Buffer.byteLength(content);
  if (bytes > sizeBudget) throw new Error(`results.json would be ${bytes} bytes, over the ${sizeBudget}-byte budget`);
  fs.mkdirSync(outputDir, { recursive: true });
  writeAtomically(outputFile, content);

  console.table(results.pools.map((pool) => ({
    pool: pool.pool.name,
    period: `${date(pool.fromTs)}→${date(pool.toTs)}`,
    candles: pool.candles,
    agentPnl: `${usd(pool.agentPnlUsd)} (${pool.agentPnlPct.toFixed(2)}%)`,
    hold: `${usd(pool.holdPnlUsd)} (${pool.holdPnlPct.toFixed(2)}%)`,
    static: `${usd(pool.staticRangePnlUsd)} (${pool.staticRangePnlPct.toFixed(2)}%)`,
    fees: pool.feesUsd.toFixed(2),
    feeApr: `${pool.feeAprPct.toFixed(1)}%`,
    il: pool.impermanentLossUsd.toFixed(2),
    swap: pool.swapCostsUsd.toFixed(2),
    rebal: pool.rebalances,
    exits: pool.dangerExits,
    falseExits: pool.falseExits,
    inRange: `${pool.timeInRangePct.toFixed(1)}%`,
  })));
  console.log("Weekend gap aggregate:", results.weekendGapReport.aggregate);
  console.log("Audit counts:", results.mistakesAudit.counts, "net benefit:", results.mistakesAudit.netBenefitUsd);
  console.log(`Wrote ${path.relative(process.cwd(), outputFile)} (${bytes} bytes)`);
}

main();
