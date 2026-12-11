import type { PoolToken, SourceResult } from "../lib/types";
import { readJson, readNumber, readObject, readString, request } from "./http";

export interface MeteoraPool {
  address: string;
  name: string;
  binStep: number;
  baseFeePct: number;
  dynamicFeePct: number;
  protocolFeePct: number;
  currentPrice: number;
  tvlUsd: number;
  volume24hUsd: number;
  fees24hUsd: number;
  tokenX: PoolToken;
  tokenY: PoolToken;
}

function parseToken(value: unknown, field: string): PoolToken {
  const token = readObject(value, field);
  return {
    address: readString(token.address, `${field} address`),
    symbol: readString(token.symbol, `${field} symbol`),
    decimals: readNumber(token.decimals, `${field} decimals`),
  };
}

export async function fetchMeteoraPool(poolAddress: string, signal?: AbortSignal): Promise<SourceResult<MeteoraPool>> {
  const endpoint = `https://dlmm.datapi.meteora.ag/pools/${encodeURIComponent(poolAddress)}`;
  const response = await request(endpoint, { signal });
  const pool = readObject(await readJson(response, endpoint), "Meteora pool");
  const config = readObject(pool.pool_config, "Meteora pool config");
  const volume = readObject(pool.volume, "Meteora volume");
  const fees = readObject(pool.fees, "Meteora fees");

  return {
    data: {
      address: readString(pool.address, "Meteora pool address"),
      name: readString(pool.name, "Meteora pool name"),
      binStep: readNumber(config.bin_step, "Meteora bin step"),
      baseFeePct: readNumber(config.base_fee_pct, "Meteora base fee"),
      dynamicFeePct: readNumber(pool.dynamic_fee_pct, "Meteora dynamic fee"),
      protocolFeePct: readNumber(config.protocol_fee_pct, "Meteora protocol fee"),
      currentPrice: readNumber(pool.current_price, "Meteora current price"),
      tvlUsd: readNumber(pool.tvl, "Meteora TVL"),
      volume24hUsd: readNumber(volume["24h"], "Meteora 24-hour volume"),
      fees24hUsd: readNumber(fees["24h"], "Meteora 24-hour fees"),
      tokenX: parseToken(pool.token_x, "Meteora token X"),
      tokenY: parseToken(pool.token_y, "Meteora token Y"),
    },
    endpoint,
    fetchedAt: new Date().toISOString(),
  };
}
