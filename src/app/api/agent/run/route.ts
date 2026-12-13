import { runAgentCycle } from "@/server/agent-runner";
import { apiResponse, readRequestObject } from "@/server/api";
import { RuntimeInputError } from "@/server/runtime-store";
import { requireStrategistOwner } from "@/server/strategist";

export const dynamic = "force-dynamic";

export const POST = (request: Request) => apiResponse(async () => {
  requireStrategistOwner(request);
  const { mode = "propose", poolAddresses, simulateTransactions } = await readRequestObject(request, true);
  if (mode !== "propose" && mode !== "live") throw new RuntimeInputError("Invalid execution mode.");
  if (poolAddresses !== undefined && (!Array.isArray(poolAddresses) || poolAddresses.some((pool) => typeof pool !== "string"))) {
    throw new RuntimeInputError("poolAddresses must be an array of tracked pool addresses.");
  }
  if (simulateTransactions !== undefined && typeof simulateTransactions !== "boolean") {
    throw new RuntimeInputError("simulateTransactions must be a boolean.");
  }
  return runAgentCycle({ mode, poolAddresses, simulateTransactions });
});
