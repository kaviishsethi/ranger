import { PublicKey } from "@solana/web3.js";
import { TRACKED_POOLS } from "@/lib/pools";
import { apiResponse } from "@/server/api";
import { fetchTokenTopPools } from "@/server/coingecko";
import { isObject } from "@/server/http";
import { RuntimeInputError } from "@/server/runtime-store";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => apiResponse(async () => {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get("mint") ?? TRACKED_POOLS[0].tokenX.address;
  let mint: string;
  try {
    mint = new PublicKey(token).toBase58();
  } catch {
    throw new RuntimeInputError("Invalid Solana token mint.");
  }
  const page = Number(searchParams.get("page") ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 10) throw new RuntimeInputError("Page must be between 1 and 10.");
  const { data, endpoint, fetchedAt } = await fetchTokenTopPools(mint, page);
  const pools = data.pools.map((pool) => {
    const dex = pool.relationships?.dex;
    const dexId = isObject(dex) && isObject(dex.data) && typeof dex.data.id === "string" ? dex.data.id : null;
    return { ...pool, dexId };
  });
  return { mint, page, endpoint, fetchedAt, pools, included: data.included };
}, "CoinGecko pool discovery failed.", 502);
