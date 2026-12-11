import { apiResponse, readRequestObject } from "@/server/api";
import { portfolioView, runPortfolio } from "@/server/portfolio";
import { requireStrategistOwner } from "@/server/strategist";

export const dynamic = "force-dynamic";

export const GET = () => apiResponse(() => portfolioView(), "Could not read the portfolio.");
export const POST = (request: Request) => apiResponse(async () => {
  requireStrategistOwner(request);
  return runPortfolio(await readRequestObject(request), undefined, request.signal);
}, "Could not verify the wallet, prices or strategy. No new allocation was authorized.", 502);
