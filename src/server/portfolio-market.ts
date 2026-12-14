import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { assetDirectory } from "./asset-directory";
import { assets } from "../engine/portfolio";
import { cryptoMajor, manageablePair, hasCryptoReplay } from "../lib/crypto-majors";
import { getPoolByAddress, solUsd, TRACKED_POOLS } from "../lib/pools";
import type { Holding, Mandate, PortfolioCandidate } from "../lib/portfolio";
import type { PolicyConfig } from "../lib/types";
import { loadSnapshot } from "../replay/runner";
import { fetchDlmmOwnerPositions, type OnchainLpPosition } from "../solana/meteora-dlmm";
import { createSolanaConnection } from "../solana/rpc";
import { proposalConfig } from "./agent-runner";
import { fetchPortfolioMarks } from "./coingecko";
import { isObject } from "./http";
import { DEFAULT_SNAPSHOT_DIR, screenPoolsByMint, screenSolUsd } from "./pool-screener";
import { RuntimeInputError } from "./runtime-store";

export type Balances = Record<string, number>;
export type Inventory = {
  base: number; outside: Balances; quoteUsd: number; priceUsd: number; asOf: string;
  positions: Record<string, OnchainLpPosition[]>; values: Balances;
};

export function assetPools(mint: string) {
  return TRACKED_POOLS.filter(pool => pool.tokenX.address === mint && pool.assetClass === "tokenized_stock");
}

export function walletKey(value: unknown) {
  try {
    if (typeof value === "string" && value.length >= 32 && value.length <= 44 && PublicKey.isOnCurve(value)) {
      const key = new PublicKey(value);
      if (key.toBase58() === value) return key;
    }
  } catch { /* Malformed base58. */ }
  throw new RuntimeInputError("Invalid Solana wallet address.");
}

/** A simulation can start without a wallet. Resolve mint precision on-chain. */
export async function simulationAsset(mint: string, signal?: AbortSignal): Promise<Holding> {
  const major = cryptoMajor(mint);
  if (!process.env.COINGECKO_API_KEY?.trim()) {
    if (major && hasCryptoReplay(mint)) return { ...major, precisionLimited: false };
    throw new RuntimeInputError("New assets require live CoinGecko prices.");
  }
  const asset = major ?? (await assetDirectory()).assets.find(a => a.mint === mint);
  if (!asset) throw new RuntimeInputError("Unsupported Solana product.");
  const { value } = await createSolanaConnection(signal).getParsedAccountInfo(new PublicKey(mint));
  if (!value || ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some(id => id.equals(value.owner)) ||
      !("parsed" in value.data) || value.data.parsed.type !== "mint") throw new RuntimeInputError("Invalid token mint.");
  const decimals = value.data.parsed.info.decimals;
  if (major && (decimals !== major.decimals || !value.owner.equals(TOKEN_PROGRAM_ID))) {
    throw new RuntimeInputError("Crypto mint verification failed.");
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 15) throw new RuntimeInputError("Unsupported mint precision.");
  return { ...asset, decimals, precisionLimited: false };
}

export async function walletHoldings(wallet: unknown, signal?: AbortSignal) {
  const owner = walletKey(wallet);
  const rpc = createSolanaConnection(signal);
  const programs = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
  const [directory, results, lamports] = await Promise.all([
    assetDirectory(), Promise.all(programs.map(programId => rpc.getParsedTokenAccountsByOwner(owner, { programId }))),
    rpc.getBalance(owner),
  ]);
  signal?.throwIfAborted();
  const listed = new Map(directory.assets.map(a => [a.mint, a]));
  const totals = new Map<string, { raw: bigint; decimals: number; display: number }>();
  // Native lamports belong to the wallet itself. SPL accounts contain only
  // the wrapped portion. Use the same sum again when rechecking a plan.
  const sol = solUsd.tokenX;
  totals.set(sol.address, { raw: nativeUnits(lamports), decimals: sol.decimals, display: lamports / 10 ** sol.decimals });
  const seen = new Set<string>();
  for (const [index, accounts] of results.entries()) {
    for (const { pubkey, account } of accounts.value) {
      const info = account.data.parsed.info;
      if (!listed.has(info.mint) || info.state !== "initialized") continue;
      const key = pubkey.toBase58();
      const { decimals, amount } = info.tokenAmount;
      const previous = totals.get(info.mint);
      const major = cryptoMajor(info.mint);
      const tracked = major ?? assets.find(a => a.mint === info.mint);
      if (info.owner !== owner.toBase58() || !account.owner.equals(programs[index]) || seen.has(key) ||
          (major && !account.owner.equals(TOKEN_PROGRAM_ID)) ||
          !Number.isInteger(decimals) || decimals < 0 || decimals > 255 || typeof amount !== "string" || !/^\d+$/.test(amount) ||
          (previous && previous.decimals !== decimals) || (tracked && tracked.decimals !== decimals)) {
        throw new Error("Invalid token account");
      }
      seen.add(key);
      // Token-2022 can scale the displayed quantity. Limits always use mint units.
      const ui = Number(info.tokenAmount.uiAmountString ?? Number(amount) / 10 ** decimals);
      totals.set(info.mint, { raw: (previous?.raw ?? 0n) + BigInt(amount), decimals, display: (previous?.display ?? 0) + ui });
    }
  }
  const balances: Balances = Object.fromEntries(assets.map(a => [a.mint, 0]));
  const holdings: Holding[] = [];
  for (const asset of directory.assets) {
    const entry = totals.get(asset.mint);
    if (!entry?.raw) continue;
    const { raw, decimals } = entry;
    balances[asset.mint] = Number(raw) / 10 ** decimals;
    const scaled = Number.isFinite(entry.display) && Math.abs(entry.display - balances[asset.mint]) >= 0.5 / 10 ** decimals;
    holdings.push({ ...asset, decimals, ...(scaled && { displayAmount: entry.display }),
      precisionLimited: raw > BigInt(Number.MAX_SAFE_INTEGER) || decimals > 15 });
  }
  return { balances, holdings, source: directory.source, fetchedAt: directory.fetchedAt };
}

function nativeUnits(lamports: number) {
  if (!Number.isSafeInteger(lamports) || lamports < 0) throw new Error("Invalid native SOL balance");
  return BigInt(lamports);
}

async function tokenBalance(rpc: ReturnType<typeof createSolanaConnection>, owner: PublicKey, address: string, decimals: number) {
  const accounts = await rpc.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(address) });
  let units = 0n;
  for (const { account } of accounts.value) {
    const info = account.data.parsed.info;
    if (info.mint !== address || info.owner !== owner.toBase58() || info.tokenAmount.decimals !== decimals) {
      throw new Error("Unexpected token account");
    }
    if (info.state === "initialized") units += BigInt(info.tokenAmount.amount);
  }
  if (address === solUsd.tokenX.address) units += nativeUnits(await rpc.getBalance(owner));
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Balance exceeds safe precision");
  return Number(units) / 10 ** decimals;
}

export async function inventory(plan: Mandate, owner: PublicKey | undefined, outside?: Balances, monitored?: Holding): Promise<Inventory> {
  const { mint, amount } = plan;
  const pools = assetPools(mint);
  const asset = assets.find(a => a.mint === mint) ?? monitored;
  if (!asset || asset.mint !== mint) throw new RuntimeInputError("Unknown asset.");
  if (!process.env.COINGECKO_API_KEY?.trim()) {
    if (owner) throw new RuntimeInputError("Wallet plans require live CoinGecko prices.");
    const snapshot = loadSnapshot(DEFAULT_SNAPSHOT_DIR, true);
    const last = snapshot.pools.filter(p => p.pool.tokenX.address === mint && (!monitored || p.pool.category === "crypto"))
      .map(p => p.ohlcvUsd.at(-1)!).sort((a, b) => b.ts - a.ts)[0];
    if (!last || !(last.close > 0)) throw new RuntimeInputError("Missing snapshot price.");
    return { base: amount, outside: {}, quoteUsd: 0, positions: {}, values: {}, priceUsd: last.close,
      asOf: new Date((last.ts + 3600) * 1000).toISOString() };
  }
  const quotes = new Map(pools.map(p => [p.tokenY.address, p.tokenY]));
  const signal = AbortSignal.timeout(15_000);
  const marks = await fetchPortfolioMarks([mint, ...(owner ? quotes.keys() : [])], signal);
  const result: Inventory = { base: amount, outside: {}, quoteUsd: 0, positions: {}, values: {},
    priceUsd: marks.data[mint].price, asOf: new Date(marks.data[mint].at * 1000).toISOString() };
  if (!owner) return result;
  const rpc = createSolanaConnection(signal);
  const signers = proposalConfig("SOLANA_POSITION_SIGNERS");
  const balance = (address: string, decimals: number) => tokenBalance(rpc, owner, address, decimals);
  const owned = await balance(mint, asset.decimals);
  if (outside === undefined && owned < amount) throw new RuntimeInputError("The wallet has insufficient spendable tokens.");
  result.outside[mint] = outside?.[mint] ?? owned - amount;
  result.base = Math.min(amount, Math.max(0, owned - result.outside[mint]));
  const quoteValues = await Promise.all([...quotes].map(async ([address, token]) => {
    const held = await balance(address, token.decimals);
    result.outside[address] = outside?.[address] ?? held;
    return Math.max(0, held - result.outside[address]) * marks.data[address].price;
  }));
  result.quoteUsd = quoteValues.reduce((sum, value) => sum + value, 0);
  // An unrelated wallet position must never be swept into a mandate withdrawal.
  for (const pool of pools) {
    const authorized = new Set<string>((signers[pool.address] ?? []).map(String));
    if (!authorized.size) continue;
    const { data } = await fetchDlmmOwnerPositions(pool.address, owner, rpc);
    const positions = data.filter(p => authorized.has(String(p.publicKey)));
    if (!positions.length) continue;
    if (!outside) throw new RuntimeInputError("Use unused position signers for a new asset plan.");
    result.positions[pool.address] = positions;
    result.values[pool.address] = positions.reduce((usd, p) => usd +
      Number(p.totalXAmount) / 10 ** asset.decimals * result.priceUsd +
      Number(p.totalYAmount) / 10 ** pool.tokenY.decimals * marks.data[pool.tokenY.address].price, 0);
  }
  return result;
}

export interface Discovery {
  rows: PortfolioCandidate[];
  caps: Map<string, number>;
}

export async function discover(mint: string, policy: PolicyConfig, live: boolean, signal?: AbortSignal): Promise<Discovery> {
  const seen = new Map<string, PortfolioCandidate>();
  const caps = new Map<string, number>();
  for (let page = 1; page <= (live ? 2 : 1); page++) {
    const result = await screenPoolsByMint({ mint, page, mode: live ? "live" : "snapshot" }, signal, policy);
    for (const pool of result.pools) {
      if (!["meteora", "meteora-dlmm", "meteora-dlmm-pro"].includes(pool.dexId ?? "")) continue;
      const address = pool.attributes.address;
      const token = (key: string) => {
        const link = pool.relationships?.[key];
        return isObject(link) && isObject(link.data) ? link.data.id : null;
      };
      const base = token("base_token");
      const quote = token("quote_token");
      if (seen.has(address) || ![base, quote].includes("solana_" + mint)) continue;
      const tracked = getPoolByAddress(address);
      if (!live && cryptoMajor(mint) && (tracked?.category !== "crypto" || tracked.tokenX.address !== mint)) continue;
      const screen = result.screening.pools.find(row => row.poolAddress === address);
      const matches = tracked?.assetClass === "tokenized_stock" && tracked.tokenX.address === mint && base === "solana_" + mint && quote === "solana_" + tracked.tokenY.address;
      const reserve = Number(pool.attributes.reserve_in_usd);
      const reason = !matches ? "Research only. No allocation will be proposed."
        : tracked.category === "dead" ? "Depleted liquidity."
        : !policy.allowedPoolAddresses.includes(address) || !policy.allowTokenizedStocksLive ? "Blocked by owner policy."
        : !screen || screen.tier !== "recommended" ? "Insufficient liquidity, coverage or fee evidence."
        : "Needs a verified strategy for this asset plan.";
      if (matches && tracked.category !== "dead" && policy.allowedPoolAddresses.includes(address) &&
          policy.allowTokenizedStocksLive && screen?.tier === "recommended") caps.set(address, screen.recommendedCapitalUsd);
      seen.set(address, { poolAddress: address, poolName: tracked?.name ?? pool.attributes.name.slice(0, 100),
        action: "idle", tier: screen?.tier ?? "unverified", score: screen?.score ?? null,
        tvlUsd: screen?.tvlUsd ?? (pool.attributes.reserve_in_usd != null && Number.isFinite(reserve) && reserve >= 0 ? reserve : null),
        lpFeeRate: screen?.lpFeeRate ?? null, risks: screen?.flags ?? [],
        allocatedAmount: 0, currentUsd: 0, reason, source: result.endpoint,
        ...(pool.dexId === "meteora" && typeof base === "string" && typeof quote === "string" &&
          manageablePair(base.slice(7), quote.slice(7)) ? { manageable: { tokenX: base.slice(7), tokenY: quote.slice(7) } } : {}) });
    }
    if (result.pools.length < 20) break;
  }
  // USDC often has no Meteora results among the top 40 across all DEXes.
  if (live && mint === solUsd.tokenY.address && !seen.size) {
    const lookup = await screenSolUsd(policy, signal);
    if (lookup) {
      const { poolAddress, poolName, tier, score, tvlUsd, lpFeeRate, flags } = lookup.screen;
      seen.set(poolAddress, { poolAddress, poolName, tier, score, tvlUsd, lpFeeRate, risks: flags,
        action: "idle", allocatedAmount: 0, currentUsd: 0, source: lookup.endpoint,
        reason: "Direct Meteora pool lookup. Research only." });
    }
  }
  return { rows: [...seen.values()].sort((a,b) => (b.score ?? -1) - (a.score ?? -1)), caps };
}
