import { cbBtc, solUsd, TRACKED_POOLS } from "./pools";
import type { AssetDirectory, ListedAsset } from "./portfolio";
import type { PoolDescriptor } from "./types";

// CoinGecko Solana platform IDs. Keep each bridge/issuer separate, even
// when multiple tokens represent the same underlying asset.
export const cryptoMajors: readonly (ListedAsset & { decimals: number })[] = [
  { id: "wrapped-solana", symbol: "SOL", name: "Solana", mint: solUsd.tokenX.address, decimals: solUsd.tokenX.decimals },
  { id: "coinbase-wrapped-btc", symbol: "cbBTC", name: "Bitcoin (Coinbase)", mint: cbBtc.address, decimals: cbBtc.decimals },
  { id: "ethereum-wormhole", symbol: "WETH", name: "Ethereum (Wormhole)", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", decimals: 8 },
  { id: "wrapped-btc-wormhole", symbol: "WBTC", name: "Bitcoin (Wormhole)", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", decimals: 8 },
  { id: "usd-coin", symbol: "USDC", name: "USD Coin", mint: solUsd.tokenY.address, decimals: solUsd.tokenY.decimals },
  { id: "tether", symbol: "USDT", name: "Tether", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6 },
  { id: "jupiter-exchange-solana", symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
];

export function cryptoMajor(mint: string) {
  return cryptoMajors.find(asset => asset.mint === mint);
}

export function hasCryptoReplay(mint: string) {
  return !!cryptoMajor(mint) && TRACKED_POOLS.some(pool => pool.category === "crypto" && pool.tokenX.address === mint);
}

export function withCryptoMajors(directory: AssetDirectory): AssetDirectory {
  return { ...directory, assets: [...cryptoMajors, ...directory.assets.filter(a => !cryptoMajor(a.mint))] };
}

/** Ranger manages deposits in classic Meteora DLMM pools that pair two of these majors. */
export function manageablePair(tokenX: string, tokenY: string): boolean {
  return tokenX !== tokenY && !!cryptoMajor(tokenX) && !!cryptoMajor(tokenY);
}

/** A tracked pool Ranger can take deposits into. */
export function manageablePool(pool: Pick<PoolDescriptor, "dex" | "category" | "tokenX" | "tokenY">): boolean {
  return pool.dex === "meteora-dlmm" && pool.category !== "dead" && manageablePair(pool.tokenX.address, pool.tokenY.address);
}
