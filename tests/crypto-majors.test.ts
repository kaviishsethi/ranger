import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { cryptoMajors, withCryptoMajors } from "../src/lib/crypto-majors";
import { SOL_USD_REF_POOL, solUsd } from "../src/lib/pools";
import * as rpc from "../src/solana/rpc";
import * as cg from "../src/server/coingecko";
import { assetDirectory } from "../src/server/asset-directory";
import { discover, inventory, simulationAsset, walletHoldings } from "../src/server/portfolio-market";
import { runPortfolio, verifyPortfolioStudy } from "../src/server/portfolio";
import { createRuntimeStore } from "../src/server/runtime-store";
import { DEFAULT_POLICY } from "../src/engine/policy";
import { restoreHistory } from "../src/server/research-history";

const sol = solUsd.tokenX.address;
const usdc = solUsd.tokenY.address;
const bySymbol = (symbol: string) => cryptoMajors.find(a => a.symbol === symbol)!;
const owner = Keypair.generate().publicKey;
const origin = { fetchedAt: "2026-12-11T12:00:00Z", endpoint: "fixture" };

beforeEach(() => {
  for (const key of ["COINGECKO_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"]) vi.stubEnv(key, "");
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps the pinned crypto mints across directory refreshes without merging different BTC issuers", async () => {
  const saved = await assetDirectory();
  const live = withCryptoMajors({ ...saved, source: "live", assets: [{ ...bySymbol("SOL"), symbol: "FAKE" }, ...saved.assets] });
  expect(live.assets.filter(a => a.mint === sol)).toEqual([bySymbol("SOL")]);
  expect(new Set(cryptoMajors.map(a => a.mint)).size).toBe(7);
  expect(live.assets.filter(a => a.name.startsWith("Bitcoin (")).map(a => a.symbol)).toEqual(["cbBTC", "WBTC"]);
  await expect(simulationAsset(bySymbol("WETH").mint)).rejects.toThrow(/live CoinGecko/);
  expect(fetch).not.toHaveBeenCalled();
});

it("counts native and wrapped SOL once, keeps BTC mints separate and rechecks wallet limits", async () => {
  const account = (mint: string, decimals: number, amount: string, state = "initialized") => {
    const info = { owner: owner.toBase58(), mint, tokenAmount: { amount, decimals }, state };
    return { pubkey: Keypair.generate().publicKey, account: { owner: TOKEN_PROGRAM_ID, data: { parsed: { info } } } };
  };
  const rows = [account(sol, 9, "500000000"), account(sol, 9, "100000000", "frozen"),
    account(bySymbol("cbBTC").mint, 8, "1000000"), account(bySymbol("WBTC").mint, 8, "2000000"),
    account(bySymbol("WETH").mint, 8, "50000000")];
  const rpcMock = {
    getBalance: vi.fn().mockResolvedValue(2000000000),
    getParsedTokenAccountsByOwner: async (_owner: PublicKey, filter: { mint?: PublicKey; programId?: PublicKey }) => ({
      value: filter.mint ? rows.slice(0, 2) : filter.programId?.equals(TOKEN_PROGRAM_ID) ? rows : [],
    }),
  };
  vi.spyOn(rpc, "createSolanaConnection").mockReturnValue(rpcMock as unknown as ReturnType<typeof rpc.createSolanaConnection>);
  const result = await walletHoldings(owner.toBase58());
  expect(result.balances).toMatchObject({ [sol]: 2.5, [bySymbol("cbBTC").mint]: 0.01, [bySymbol("WBTC").mint]: 0.02, [bySymbol("WETH").mint]: 0.5 });
  const holding = result.holdings.find(h => h.mint === sol);
  vi.stubEnv("COINGECKO_API_KEY", "fixture");
  vi.spyOn(cg, "fetchPortfolioMarks").mockResolvedValue({ ...origin, data: { [sol]: { price: 100, at: 1000 } } });
  const plan = { mint: sol, amount: 2.5, mandate: "preserve", stopLossPct: 10 } as const;
  expect(await inventory(plan, owner, undefined, holding)).toMatchObject({ base: 2.5, quoteUsd: 0, positions: {} });
  await expect(inventory({ ...plan, amount: 2.51 }, owner, undefined, holding)).rejects.toThrow(/insufficient/);
  rpcMock.getBalance.mockResolvedValue(-1);
  await expect(inventory(plan, owner, undefined, holding)).rejects.toThrow(/native SOL/);
});

it.each(["SOL", "cbBTC"])("researches saved %s history offline without an execution report or duplicate snapshot", async symbol => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-major-"));
  try {
    const store = createRuntimeStore(root);
    const mint = bySymbol(symbol).mint;
    const result = await runPortfolio({ action: "start", wallet: null, mint, amount: 0.05, mandate: "yield", stopLossPct: 10 }, store);
    expect(result.portfolio).toMatchObject({ symbol, source: "snapshot", watchOnly: true, status: "idle",
      research: { mode: "offline", history: { reference: null, designs: expect.any(Array) } } });
    expect(result).not.toHaveProperty("proposals");
    const stored = store.readPortfolio()!;
    expect(stored.reports).toEqual({});
    const { archive, address, report } = stored.study!;
    expect(archive).toEqual({ source: "v1", sha256: expect.any(String) });
    expect(report.trials.every(t => !t.overrides.blueprint?.equitySession)).toBe(true);
    expect(verifyPortfolioStudy(store).trials).toBe(3);
    expect(() => restoreHistory({ ...archive, sha256: "bad" }, mint, address)).toThrow(/hash/);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}, 15000);

it("fails closed when a USDC direct lookup returns the wrong mint", async () => {
  vi.spyOn(cg, "fetchTokenTopPools").mockResolvedValue({ ...origin, data: { pools: [], included: [] } });
  const link = (id: string) => ({ data: { id } });
  vi.spyOn(cg, "fetchPoolMeta").mockResolvedValue({ ...origin, data: {
    id: "solana_" + SOL_USD_REF_POOL, type: "pool", attributes: { address: SOL_USD_REF_POOL, name: "SOL / USDC" },
    relationships: { dex: link("meteora"), base_token: link("solana_" + sol), quote_token: link("solana_" + bySymbol("USDT").mint) },
    included: [],
  } });
  expect(await discover(usdc, DEFAULT_POLICY, true)).toEqual({ rows: [], caps: new Map() });
  expect(cg.fetchPoolMeta).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});
