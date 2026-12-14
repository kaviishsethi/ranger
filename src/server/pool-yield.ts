import { TRACKED_POOLS } from "../lib/pools";
import { fetchMeteoraPool } from "./meteora-api";

export interface PoolYield { tvlUsd: number; fees24hUsd: number; feeAprPct: number; volume24hUsd: number }

const TTL_MS = 5 * 60_000;
let cache: { at: number; value: Promise<Record<string, PoolYield>> } | null = null;

/**
 * 24h fee APR per classic DLMM pool: Meteora's reported 24-hour fees ÷ TVL × 365. It is pool-wide: a concentrated
 * range earns more than this while in range and nothing outside it. DLMM Pro pools are not in Meteora's classic API.
 */
export function poolYields(): Promise<Record<string, PoolYield>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const value = Promise.all(TRACKED_POOLS.filter((pool) => pool.dex === "meteora-dlmm").map(async (pool) => {
    try {
      const { data } = await fetchMeteoraPool(pool.address);
      if (!(data.tvlUsd > 0)) return null;
      return [pool.address, {
        tvlUsd: data.tvlUsd, fees24hUsd: data.fees24hUsd, volume24hUsd: data.volume24hUsd,
        feeAprPct: data.fees24hUsd / data.tvlUsd * 365 * 100,
      }] as const;
    } catch {
      return null;
    }
  })).then((rows) => Object.fromEntries(rows.filter((row) => row !== null)));
  cache = { at: Date.now(), value };
  // A failed refresh should not pin an empty table for five minutes.
  value.then((rows) => { if (!Object.keys(rows).length) cache = null; }, () => { cache = null; });
  return value;
}
