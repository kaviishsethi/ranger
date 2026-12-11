import { hasCryptoReplay } from "@/lib/crypto-majors";
import { assets } from "@/engine/portfolio";
import { apiResponse } from "@/server/api";
import { assetDirectory } from "@/server/asset-directory";
import { discover } from "@/server/portfolio-market";
import { RuntimeInputError, runtimeStore } from "@/server/runtime-store";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => apiResponse(async () => {
  const mint = new URL(request.url).searchParams.get("mint");
  if (!mint || !(await assetDirectory()).assets.some(asset => asset.mint === mint)) {
    throw new RuntimeInputError("Unknown Solana product.");
  }
  const live = !!process.env.COINGECKO_API_KEY?.trim();
  if (!live && !hasCryptoReplay(mint) && !assets.some(a => a.mint === mint)) {
    throw new RuntimeInputError("Live discovery requires CoinGecko access.");
  }
  const { rows, caps } = await discover(mint, runtimeStore.readPolicy(), live, request.signal);
  // Preflight can identify research candidates, never approve a strategy.
  const strategy = !assets.some(a => a.mint === mint) ? "research"
    : rows.some(row => (caps.get(row.poolAddress) ?? 0) > 0) ? "test" : "idle";
  return { mint, rows, live, strategy };
}, "Pool discovery is unavailable.", 502);
