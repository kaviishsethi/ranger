import { PublicKey } from "@solana/web3.js";
import { getPoolsByCategory } from "@/lib/pools";
import { apiResponse } from "@/server/api";
import { screenPoolsByMint, screenTrackedPoolsFromSnapshot } from "@/server/pool-screener";
import { RuntimeInputError, runtimeStore } from "@/server/runtime-store";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => apiResponse(async () => {
  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope") ?? "mint";
  if (scope === "tracked") return { screening: screenTrackedPoolsFromSnapshot(undefined, runtimeStore.readPolicy()) };
  if (scope !== "mint") throw new RuntimeInputError("Invalid discovery scope.");
  const token = searchParams.get("mint") ?? getPoolsByCategory("tokenized_stock")[0].tokenX.address;
  let mint: string;
  try {
    mint = new PublicKey(token).toBase58();
  } catch {
    throw new RuntimeInputError("Invalid Solana token mint.");
  }
  const page = Number(searchParams.get("page") ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 10) throw new RuntimeInputError("Page must be between 1 and 10.");
  const mode = searchParams.get("mode") ?? "auto";
  if (mode !== "auto" && mode !== "live" && mode !== "snapshot") throw new RuntimeInputError("Invalid discovery mode.");
  return screenPoolsByMint({ mint, page, mode }, request.signal, runtimeStore.readPolicy());
}, "CoinGecko pool discovery failed.", 502);
