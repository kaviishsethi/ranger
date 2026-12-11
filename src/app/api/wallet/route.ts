import { apiResponse, readRequestObject, sameOrigin } from "@/server/api";
import { walletHoldings } from "@/server/portfolio-market";
import { RuntimeInputError } from "@/server/runtime-store";

// A public balance read has no effect on authorization or portfolio state.
export const POST = (request: Request) => apiResponse(async () => {
  if (!sameOrigin(request)) throw new RuntimeInputError("Cross-origin wallet lookup blocked.");
  const { address } = await readRequestObject(request);
  return { address, ...await walletHoldings(address, request.signal) };
}, "Solana could not load your balances. Retry or use a simulation.", 502);
