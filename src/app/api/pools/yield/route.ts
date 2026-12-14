import { apiResponse } from "@/server/api";
import { poolYields } from "@/server/pool-yield";

export const dynamic = "force-dynamic";

export const GET = () => apiResponse(async () => ({ yields: await poolYields() }), "Pool yields are unavailable.", 502);
