import { apiResponse } from "@/server/api";
import { getReceipts } from "@/server/dashboard-data";

export const dynamic = "force-dynamic";
export const GET = (request: Request) => apiResponse(() => getReceipts(new URL(request.url).searchParams));
