import { apiResponse } from "@/server/api";
import { getPositions } from "@/server/dashboard-data";

export const dynamic = "force-dynamic";
export const GET = () => apiResponse(getPositions);
