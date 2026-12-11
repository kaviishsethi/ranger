import { apiResponse, readRequestObject } from "@/server/api";
import { RuntimeInputError } from "@/server/runtime-store";
import { applyVerifiedProposal, requireStrategistOwner } from "@/server/strategist";

export const dynamic = "force-dynamic";

export const POST = (request: Request) => apiResponse(async () => {
  requireStrategistOwner(request);
  const { poolAddress, proposalId, action = "apply", scorecardSha256 } = await readRequestObject(request);
  if (typeof poolAddress !== "string" || typeof proposalId !== "string" || (action !== "apply" && action !== "remove")) {
    throw new RuntimeInputError("Expected poolAddress, proposalId and an apply or remove action.");
  }
  if (scorecardSha256 !== undefined && typeof scorecardSha256 !== "string") {
    throw new RuntimeInputError("scorecardSha256 must be a string.");
  }
  return { policy: await applyVerifiedProposal({ poolAddress, proposalId, action, scorecardSha256 }) };
}, "Strategist proposal could not be applied.");
