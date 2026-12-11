import { apiResponse } from "@/server/api";
import { getStrategistView } from "@/server/dashboard-data";

export const dynamic = "force-dynamic";
export const GET = () => apiResponse(getStrategistView);
