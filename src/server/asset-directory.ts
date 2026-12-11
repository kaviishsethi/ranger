import { PublicKey } from "@solana/web3.js";
import { withCryptoMajors } from "../lib/crypto-majors";
import { assets } from "../engine/portfolio";
import type { AssetDirectory, ListedAsset } from "../lib/portfolio";
import { solanaPlatforms, tokenizedProducts } from "./coingecko";
import saved from "../../data/assets/solana.json";

export async function loadDirectory(): Promise<AssetDirectory> {
  const signal = AbortSignal.timeout(25_000);
  const [platforms, first] = await Promise.all([solanaPlatforms(signal), tokenizedProducts(1, signal)]);
  const byMint = new Map<string, ListedAsset>();
  let result = first;
  for (let page = 1; ; page++) {
    for (const coin of result.data) {
      const mint = platforms.data.get(coin.id);
      if (!mint || byMint.has(mint)) continue;
      try {
        if (new PublicKey(mint).toBase58() !== mint) continue;
      } catch { continue; }
      if (!/^[a-z0-9_-]+$/.test(coin.id) || !coin.symbol.trim() || !coin.name.trim()) continue;
      const ticker = coin.symbol.toUpperCase().slice(0, 32);
      const symbol = assets.find(a => a.mint === mint)?.symbol ??
        (/\bxStock[s]?$/i.test(coin.name) && ticker.endsWith("X") ? ticker.slice(0, -1) + "x" : ticker);
      byMint.set(mint, { id: coin.id, mint, symbol, name: coin.name.slice(0, 100) });
    }
    if (result.data.length < 250) break;
    if (page >= 20) throw new Error("Incomplete tokenized product list");
    result = await tokenizedProducts(page + 1, signal);
  }
  if (assets.some(a => !byMint.has(a.mint))) throw new Error("Incomplete platform mapping");
  return { assets: [...byMint.values()], fetchedAt: result.fetchedAt, source: "live" };
}

// Share one refresh across tabs. Never cache addresses, balances or wallet results.
let refresh: Promise<AssetDirectory> | undefined;
let expires = 0;
export function assetDirectory(): Promise<AssetDirectory> {
  const fallback = withCryptoMajors({ ...saved, source: "saved" });
  if (!process.env.COINGECKO_API_KEY?.trim()) return Promise.resolve(fallback);
  if (!refresh || Date.now() >= expires) {
    expires = Date.now() + 3_600_000;
    refresh = loadDirectory().then(withCryptoMajors).catch(() => {
      expires = Date.now() + 60_000;
      return fallback;
    });
  }
  return refresh;
}
