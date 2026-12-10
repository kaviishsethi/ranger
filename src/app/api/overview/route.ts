import { apiResponse } from "@/server/api";
import { getOverview } from "@/server/dashboard-data";

export const dynamic = "force-dynamic";
export const GET = () => apiResponse(getOverview);
