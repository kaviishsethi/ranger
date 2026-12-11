import { apiResponse } from "@/server/api";
import { assetDirectory } from "@/server/asset-directory";

export const dynamic = "force-dynamic";
export const GET = () => apiResponse(assetDirectory, "Could not load the Solana asset directory.");
