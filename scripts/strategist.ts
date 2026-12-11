import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  COMMITTED_DOSSIER_PATH, DOSSIER_SIZE_BUDGET, generateCommittedDossier, runStrategist, verifyCommittedDossier,
} from "../src/server/strategist";

if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "verify" && !args.length) {
    const dossier = await verifyCommittedDossier();
    console.log(`Verified ${dossier.proposals.length} proposals and ${dossier.portfolio.length} portfolio scorecards · ${dossier.dossierSha256}`);
    return;
  }
  if (command !== "run" || args.some((arg) => !arg.startsWith("--mode=") && !arg.startsWith("--pool=") && arg !== "--write-committed")) {
    throw new Error("Usage: strategist run [--mode=auto|live|offline] [--pool=address] [--write-committed], or strategist verify");
  }
  const mode = args.find((arg) => arg.startsWith("--mode="))?.slice(7) ?? "auto";
  const poolAddress = args.find((arg) => arg.startsWith("--pool="))?.slice(7);
  if (mode !== "auto" && mode !== "live" && mode !== "offline") throw new Error("Invalid mode");
  const write = args.includes("--write-committed");
  if (write && (mode !== "offline" || poolAddress !== undefined)) throw new Error("Committed dossiers require a full offline run.");
  const dossier = write ? await generateCommittedDossier() : await runStrategist({ mode, poolAddress });
  if (write) {
    const content = JSON.stringify(dossier, null, 2) + "\n";
    const bytes = Buffer.byteLength(content);
    if (bytes > DOSSIER_SIZE_BUDGET) throw new Error(`Dossier exceeds the ${DOSSIER_SIZE_BUDGET}-byte storage budget.`);
    fs.mkdirSync(path.dirname(COMMITTED_DOSSIER_PATH), { recursive: true });
    const temp = `${COMMITTED_DOSSIER_PATH}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, content, { flag: "wx" });
      fs.renameSync(temp, COMMITTED_DOSSIER_PATH);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    console.log(`Wrote ${path.relative(process.cwd(), COMMITTED_DOSSIER_PATH)} (${bytes} bytes)`);
  }
  if (dossier.research) {
    const { trials, selectedTrialId, rationale } = dossier.research;
    console.table(trials.map(({ trialId, title, overrides, train }) => ({
      trialId, title, ...overrides.blueprint, trainDeltaUsd: train.deltaVsDefaultUsd,
      drawdownUsd: train.candidateMaxDrawdownUsd, nominated: trialId === selectedTrialId,
    })));
    console.log(selectedTrialId ? `Nominated trial ${selectedTrialId}` : "No nomination", rationale);
  }
  if (dossier.proposals.length) console.table(dossier.proposals.map((proposal) => ({
    pool: proposal.poolName, proposal: proposal.proposalId, train: proposal.trainDeltaVsDefaultUsd,
    test: proposal.testDeltaVsDefaultUsd, full: proposal.full.deltaVsDefaultUsd,
    offsets: proposal.positiveOffsets, verdict: proposal.verdict,
  })));
  console.log(`Dossier SHA-256: ${dossier.dossierSha256}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
