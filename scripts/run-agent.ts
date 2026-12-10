import fs from "node:fs";
import { parseArgs } from "node:util";
import { runAgentCycle } from "../src/server/agent-runner";
import { runtimeStore, type ExecutionMode } from "../src/server/runtime-store";

if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");

try {
  const { values } = parseArgs({
    options: {
      mode: { type: "string", default: "simulate" },
      pool: { type: "string", multiple: true },
      "simulate-transactions": { type: "boolean" },
      reset: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log("npm run agent:run -- --mode=simulate|propose|live [--pool=<address>] [--simulate-transactions]");
    console.log("Simulation starts each pool with $10,000 under the default policy, split 50/50 into virtual pool tokens.");
    console.log("Proposals use SOLANA_OWNER_PUBKEY and SOLANA_POSITION_SIGNERS (pool address to public keys).");
    console.log("Use --reset by itself to clear simulated state and receipts.");
  } else if (values.reset) {
    if (values.mode !== "simulate" || values.pool || values["simulate-transactions"]) {
      throw new Error("--reset must be used by itself.");
    }
    await runtimeStore.resetRuntime();
    console.log("Cleared simulated positions and runtime receipts.");
  } else {
    const result = await runAgentCycle({
      mode: values.mode as ExecutionMode,
      poolAddresses: values.pool,
      simulateTransactions: values["simulate-transactions"],
    });
    console.log(JSON.stringify({
      ...result,
      receipts: result.receipts.map(({ poolAddress, action, reason, memo, evidence, proposal }) => ({
        poolAddress, action: action.kind, reason, memo,
        sources: [...new Set(evidence.map(({ source }) => source))],
        proposal: proposal && {
          status: proposal.status, message: proposal.message,
          transactions: proposal.transactions.map(({ kind, instructionsCount, summary, simulation }) => ({
            kind, instructionsCount, summary, simulation,
          })),
        },
      })),
    }, null, 2));
    if (result.errors.length) process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Agent cycle failed.");
  process.exitCode = 1;
}
