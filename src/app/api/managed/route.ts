import { apiResponse, readRequestObject, sameOrigin } from "@/server/api";
import { agentStatuses, agentWalletsEnabled, fundAgent, prepareAgentDeposit, withdrawAgent } from "@/server/agent-wallet";
import { checkManaged, prepareDeposit, prepareWithdraw, publicKey, sendSigned } from "@/server/managed";
import { RuntimeInputError } from "@/server/runtime-store";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const actions = {
  deposit: prepareDeposit, withdraw: prepareWithdraw, send: sendSigned,
  check: async (body: Record<string, unknown>) =>
    [...await checkManaged(body), ...await agentStatuses(publicKey(body.owner, "Owner").toBase58())],
  capabilities: async () => ({ agentWallets: agentWalletsEnabled() }),
  "agent-deposit": prepareAgentDeposit, "agent-fund": fundAgent, "agent-withdraw": withdrawAgent,
};

// Phantom authorizes every deposit and withdrawal: signed transactions, or a signed message for agent withdrawals.
export const POST = (request: Request) => apiResponse(async () => {
  if (!sameOrigin(request)) throw new RuntimeInputError("Cross-origin request blocked.");
  const body = await readRequestObject(request);
  const action = actions[body.action as keyof typeof actions];
  if (!action) throw new RuntimeInputError("Unknown action.");
  return action(body);
}, "Ranger could not reach Solana or CoinGecko. Try again.");
