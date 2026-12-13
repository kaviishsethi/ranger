import { apiResponse, readRequestObject } from "@/server/api";
import { runtimeStore } from "@/server/runtime-store";
import { requireStrategistOwner } from "@/server/strategist";

export const dynamic = "force-dynamic";
export const GET = () => apiResponse(runtimeStore.readPolicy);
export const PUT = (request: Request) => apiResponse(async () => {
  requireStrategistOwner(request);
  return runtimeStore.updatePolicy(await readRequestObject(request));
});
