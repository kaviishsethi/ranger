import { apiResponse, readRequestObject, sameOrigin } from "@/server/api";
import { checkManaged, prepareDeposit, prepareWithdraw, sendSigned } from "@/server/managed";
import { RuntimeInputError } from "@/server/runtime-store";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const actions = { deposit: prepareDeposit, check: checkManaged, withdraw: prepareWithdraw, send: sendSigned };

// Phantom signs every transaction, so the wallet itself authorizes each move.
export const POST = (request: Request) => apiResponse(async () => {
  if (!sameOrigin(request)) throw new RuntimeInputError("Cross-origin request blocked.");
  const body = await readRequestObject(request);
  const action = actions[body.action as keyof typeof actions];
  if (!action) throw new RuntimeInputError("Unknown action.");
  return action(body);
}, "Ranger could not reach Solana or CoinGecko. Try again.");
