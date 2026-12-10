import { apiResponse, readRequestObject } from "@/server/api";
import { runtimeStore } from "@/server/runtime-store";

export const dynamic = "force-dynamic";
export const GET = () => apiResponse(runtimeStore.readPolicy);
export const PUT = (request: Request) => apiResponse(async () => runtimeStore.updatePolicy(await readRequestObject(request)));
