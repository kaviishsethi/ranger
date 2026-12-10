import { apiResponse } from "@/server/api";
import { getScorecard } from "@/server/dashboard-data";

export const dynamic = "force-dynamic";
export const GET = () => apiResponse(getScorecard);
