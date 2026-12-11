import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import directory from "../data/assets/solana.json";
import { Keypair } from "@solana/web3.js";
import { POST as balances } from "../src/app/api/wallet/route";
import { POST } from "../src/app/api/portfolio/route";
import { allocate, assets, stopReached } from "../src/engine/portfolio";
import { DEFAULT_POLICY } from "../src/engine/policy";
import { TRACKED_POOLS } from "../src/lib/pools";
import type { PortfolioRequest } from "../src/lib/portfolio";
import { runAgentCycle } from "../src/server/agent-runner";
import { fetchPortfolioMarks } from "../src/server/coingecko";
import * as market from "../src/server/portfolio-market";
import { parsePortfolioRequest, portfolioView, runPortfolio } from "../src/server/portfolio";
import { createRuntimeStore } from "../src/server/runtime-store";
import * as rpc from "../src/solana/rpc";
import * as privy from "../src/solana/privy";
import * as dlmm from "../src/solana/meteora-dlmm";

const apple = { ...directory.assets.find(a => a.id === "apple-xstock")!, decimals: 8, precisionLimited: false };
const mint = assets[0].mint;
const start = { action: "start", mint, amount: 100, mandate: "preserve", stopLossPct: 8 } as const;
const address = TRACKED_POOLS[4].address;
const observed = (priceUsd: number): market.Inventory => ({
  base: 100, outside: {}, quoteUsd: 0, priceUsd, asOf: new Date().toISOString(), positions: {}, values: {},
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("asset plan constraints", () => {
  it("rejects unsupported assets, excess precision, missing or invalid stops and injected overrides", () => {
    for (const patch of [
      { mint: TRACKED_POOLS[0].tokenX.address }, { amount: 1e-9 }, { amount: -10 }, { amount: "10" },
      { amount: Infinity }, { stopLossPct: 0 }, { stopLossPct: 100 }, { stopLossPct: null }, { stopLossPct: NaN },
      { mandate: "free" }, { blueprint: {} }, { owner: "me" }, { wallet: "not a public key" }, { wallet: {} },
    ]) expect(() => parsePortfolioRequest({ ...start, ...patch })).toThrow();
    expect(parsePortfolioRequest({ ...start, amount: 0.00000001 })).toMatchObject({ amount: 1e-8 });
    expect(() => parsePortfolioRequest({ action: "reset" })).toThrow();
  });

  it("shares one budget, caps each venue and never spends the reserve or pending withdrawals", () => {
    const limits = new Map([["large", 10000], ["small", 125], ["skipped", 0]]);
    expect(Object.fromEntries(allocate(start, 100, 100, limits))).toEqual({ small: 1.25, large: 8.75 });
    expect(Object.fromEntries(allocate({ ...start, mandate: "yield" }, 100, 100, limits)))
      .toEqual({ small: 1.25, large: 98.75 });
    expect(allocate(start, 89, 100, limits).size).toBe(0);
    expect(allocate({ ...start, mandate: "yield" }, 0, 100, limits).size).toBe(0);
    expect(allocate(start, 100, 100, new Map()).size).toBe(0);
    expect(stopReached(92, 92, null)).toBe(true);
    expect(() => stopReached(NaN, 92, null)).toThrow();
  });

  it("rejects stale or invalid contract marks", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "test");
    for (const [usd,age] of [[5, 301], [-1, 0], [10, -90]]) {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ [mint]: { usd, last_updated_at: Math.floor(Date.now()/1000) - age } })));
      await expect(fetchPortfolioMarks([mint])).rejects.toThrow();
    }
  });

  it("verifies the wallet balance and excludes prior inventory and unrelated positions from the mark", async () => {
    const owner = Keypair.generate().publicKey;
    const signer = Keypair.generate().publicKey;
    const external = Keypair.generate().publicKey;
    vi.stubEnv("SOLANA_POSITION_SIGNERS", JSON.stringify({ [address]: [signer.toBase58()] }));
    vi.stubEnv("COINGECKO_API_KEY", "test");
    const usdc = TRACKED_POOLS[3].tokenY.address;
    const sol = TRACKED_POOLS[4].tokenY.address;
    const now = Math.floor(Date.now()/1000);
    const mockPrice = (usd: number) => ({ usd, last_updated_at: now });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ [mint]: mockPrice(100), [usdc]: mockPrice(1), [sol]: mockPrice(50) })));
    let owned = 99;
    let coins = 2;
    vi.spyOn(rpc, "createSolanaConnection").mockReturnValue({
      getBalance: async () => coins * 1e9,
      getParsedTokenAccountsByOwner: async (_owner: unknown, query: { mint: { toBase58(): string } }) => {
        const token = query.mint.toBase58();
        const decimals = token === mint ? 8 : token === usdc ? 6 : 9;
        const amount = (token === mint ? owned : token === usdc ? 40 : 0) * 10 ** decimals;
        const info = { mint: token, owner: owner.toBase58(), state: "initialized", tokenAmount: { amount: String(amount), decimals } };
        return { value: [{ account: { data: { parsed: { info } } } }] };
      },
    } as unknown as ReturnType<typeof rpc.createSolanaConnection>);
    const unrelated = { publicKey: external, totalXAmount: "99900000000", totalYAmount: "0" } as dlmm.OnchainLpPosition;
    const positions = [unrelated];
    vi.spyOn(dlmm, "fetchDlmmOwnerPositions").mockResolvedValue({ data: positions, endpoint: "rpc", fetchedAt: "" });
    await expect(market.inventory(start, owner)).rejects.toThrow(/insufficient/);
    owned = 120;
    const initial = await market.inventory(start, owner);
    expect(initial.base).toBe(100);
    expect(initial.positions).toEqual({});
    owned = 110;
    coins = 3;
    positions.push({ publicKey: signer, totalXAmount: "900000000", totalYAmount: "1000000000" } as dlmm.OnchainLpPosition);
    const after = await market.inventory(start, owner, initial.outside);
    expect(after).toMatchObject({ base: 90, quoteUsd: 50, values: { [address]: 950 } });
    expect(after.positions[address]).toHaveLength(1);
  });

  it("returns available units only for the requested wallet, excluding frozen stock", async () => {
    const address = Keypair.generate().publicKey.toBase58();
    vi.stubEnv("COINGECKO_API_KEY", "");
    const rpcMock = vi.spyOn(rpc, "createSolanaConnection").mockReturnValue({
      getBalance: async () => 0,
      getParsedTokenAccountsByOwner: vi.fn(async (key: typeof Keypair.prototype.publicKey, { programId }: { programId: typeof TOKEN_PROGRAM_ID }) => {
        expect(key.toBase58()).toBe(address);
        const asset = programId.equals(TOKEN_PROGRAM_ID) ? apple : assets[0];
        const value = ["initialized", "initialized", "frozen", "initialized"].map((state, index) => {
          const mint = index === 3 ? Keypair.generate().publicKey.toBase58() : asset.mint;
          const info = { state, owner: address, mint, tokenAmount: {
            amount: String(10 ** asset.decimals), decimals: asset.decimals, uiAmountString: asset.mint === apple.mint ? "1.005" : "1",
          } };
          return { pubkey: Keypair.generate().publicKey, account: { owner: programId, data: { parsed: { info } } } };
        });
        return { value };
      }),
    } as unknown as ReturnType<typeof rpc.createSolanaConnection>);
    const read = (origin: string) => balances(new Request("http://localhost:3136/api/wallet", {
      method: "POST", headers: { origin, host: "127.0.0.1:3136" }, body: JSON.stringify({ address }),
    }));
    expect((await read("http://other.example")).status).toBe(400);
    expect((await read("http://127.0.0.1:3000")).status).toBe(400);
    expect(rpcMock).not.toHaveBeenCalled();
    const response = await (await read("http://127.0.0.1:3136")).json();
    expect(response).toMatchObject({ address, source: "saved", balances: { [apple.mint]: 2, [mint]: 2, [assets[1].mint]: 0 } });
    expect(response.holdings).toHaveLength(2);
    expect(response.holdings).toContainEqual({ ...apple, displayAmount: 2.01 });
    const accounts = vi.mocked(rpcMock.mock.results[0].value.getParsedTokenAccountsByOwner);
    expect(accounts).toHaveBeenCalledWith(expect.anything(), { programId: TOKEN_2022_PROGRAM_ID });
  });

  it("protects owner writes, including resets", async () => {
    vi.stubEnv("STRATEGIST_OWNER_TOKEN", "owner");
    const req = new Request("http://localhost/api/portfolio", { method: "POST", body: JSON.stringify(start) });
    expect((await POST(req)).status).toBe(403);
  });
});

describe("portfolio coordination", () => {
  let root: string;
  let store: ReturnType<typeof createRuntimeStore>;
  const run = (request: PortfolioRequest) => runPortfolio(request, store);
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-plan-"));
    store = createRuntimeStore(root);
    vi.spyOn(privy, "getProposalOwner").mockReturnValue(undefined);
    vi.stubEnv("COINGECKO_API_KEY", "test");
    vi.stubEnv("SOLANA_POSITION_SIGNERS", "");
    vi.spyOn(market, "discover").mockResolvedValue({ rows: [], caps: new Map() });
    vi.spyOn(market, "inventory").mockResolvedValue(observed(100));
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it("only monitors a catalog holding, even if discovery reports a high-scoring allowlisted pool", async () => {
    const wallet = Keypair.generate().publicKey.toBase58();
    const action = { ...start, mint: apple.mint, wallet };
    vi.spyOn(market, "walletHoldings").mockResolvedValue({
      source: "live", fetchedAt: directory.fetchedAt, balances: { [apple.mint]: 100 }, holdings: [apple],
    });
    vi.mocked(market.discover).mockResolvedValue({
      caps: new Map([[address, 10000]]), rows: [{ poolAddress: address, poolName: "Test pool", action: "idle",
        score: 100, tier: "recommended", reason: "", allocatedAmount: 0, currentUsd: 0, source: "" }],
    });
    await expect(run({ ...action, mint: Keypair.generate().publicKey.toBase58() })).rejects.toThrow(/supported/);
    expect(() => parsePortfolioRequest({ ...action, wallet: null })).toThrow(/supported/);
    const { portfolio } = await run(action);
    expect(portfolio).toMatchObject({ watchOnly: true, symbol: apple.symbol, idleAmount: 100, research: null, status: "idle" });
    expect(portfolio!.candidates[0].allocatedAmount).toBe(0);
    const id = portfolio!.id;
    await expect(run({ action: "research", id })).rejects.toThrow(/automatically/);
    vi.mocked(market.inventory).mockResolvedValue(observed(92));
    const stopped = await run({ action: "check", id });
    expect(stopped.portfolio?.status).toBe("stopped");
    expect(stopped).not.toHaveProperty("proposals");
    vi.mocked(market.inventory).mockResolvedValue(observed(130));
    expect((await run({ action: "check", id })).portfolio?.status).toBe("stopped");
    await run({ action: "reset", id });
    expect(store.readPortfolio()).toBeNull();
  });

  it("keeps the same public wallet across checks and refuses rebinding", async () => {
    const key = Keypair.generate().publicKey;
    const wallet = key.toBase58();
    const result = await run({ ...start, wallet });
    expect(result).toMatchObject({ owner: wallet, configuredOwner: null, portfolio: { mode: "wallet" } });
    const check = { action: "check", id: result.portfolio!.id } as const;
    expect((await run(check)).owner).toBe(wallet);
    expect(vi.mocked(market.inventory).mock.calls.map(call => call[1]?.toBase58())).toEqual([wallet, wallet]);
    expect(() => parsePortfolioRequest({ ...check, wallet })).toThrow();
    vi.mocked(privy.getProposalOwner).mockReturnValue(Keypair.generate().publicKey);
    await expect(run(check)).rejects.toThrow(/configured/);
  });

  it("requires a matching configured owner for wallet plans and keeps simulations separate", async () => {
    const configured = Keypair.generate().publicKey;
    vi.mocked(privy.getProposalOwner).mockReturnValue(configured);
    await expect(run({ ...start, wallet: Keypair.generate().publicKey.toBase58() })).rejects.toThrow(/configured/);
    expect(market.inventory).not.toHaveBeenCalled();
    const result = await run({ ...start, wallet: null });
    expect(result).toMatchObject({ owner: null, configuredOwner: configured.toBase58(), portfolio: { mode: "model" } });
    await run({ action: "check", id: result.portfolio!.id });
    expect(vi.mocked(market.inventory).mock.calls.every(call => call[1] === undefined)).toBe(true);
  });

  it("locks at the original USD threshold and remains stopped through restarts, outages and a recovery", async () => {
    const { portfolio } = await run(start);
    const check = { action: "check", id: portfolio!.id } as const;
    expect(portfolio).toMatchObject({ status: "idle", startUsd: 10000, stopUsd: 9200, idleAmount: 100 });
    vi.mocked(market.inventory).mockResolvedValue(observed(92));
    const stopped = (await run(check)).portfolio!;
    expect(stopped.status).toBe("stopped");
    expect(portfolioView(createRuntimeStore(root)).portfolio?.stoppedAt).toBe(stopped.stoppedAt);
    vi.mocked(market.inventory).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(observed(150));
    expect((await run(check)).portfolio).toMatchObject({ status: "stopped", source: "unavailable" });
    expect((await run(check)).portfolio).toMatchObject({ status: "stopped", stoppedAt: stopped.stoppedAt, stopUsd: 9200 });
    expect(market.discover).toHaveBeenCalledTimes(1);
    await expect(runAgentCycle({ mode: "live" }, store)).rejects.toThrow(/locked/);
    await expect(run(start)).rejects.toThrow(/no longer current/);
    expect((await run({ action: "reset", id: check.id })).portfolio).toBeNull();
    await run(start);
    await expect(run(check)).rejects.toThrow(/no longer current/);
  });

  it("marks mixed LP inventory, proposes only withdrawal on a stop, and retains the lock after an RPC failure", async () => {
    const owner = Keypair.generate().publicKey;
    vi.mocked(privy.getProposalOwner).mockReturnValue(owner);
    const { portfolio } = await run(start);
    const key = Keypair.generate().publicKey;
    const obs = { ...observed(91), base: 90, quoteUsd: 100, values: { [address]: 900 },
      positions: { [address]: [{ publicKey: key } as dlmm.OnchainLpPosition] } };
    vi.mocked(market.inventory).mockResolvedValue(obs);
    const close = vi.spyOn(dlmm, "buildUnsignedDlmmCloseTx").mockRejectedValue(new Error("RPC"));
    const check = { action: "check", id: portfolio!.id } as const;
    const resp = await run(check);
    expect(resp.portfolio).toMatchObject({ valueUsd: 9190, holdUsd: 9100, status: "stopped",
      candidates: [{ action: "withdraw", allocatedAmount: 0, currentUsd: 900 }] });
    expect(close).toHaveBeenCalledWith({ owner, poolAddress: address, position: key });
    expect(store.readPortfolio()?.plan.status).toBe("stopped");
    await expect(run({ ...check, action: "reset" })).rejects.toThrow(/Withdraw/);
  });

  it("does not treat a price outage as a zero price or reuse a stale plan for new entries", async () => {
    const { portfolio } = await run(start);
    vi.mocked(market.inventory).mockRejectedValue(new Error("timeout"));
    expect((await run({ action: "check", id: portfolio!.id })).portfolio)
      .toMatchObject({ status: "paused", source: "unavailable", valueUsd: 10000, candidates: [], stoppedAt: null });
  });

  it("rejects stale writes and policy races", async () => {
    await run(start);
    const previous = store.readPortfolio()!;
    await store.updatePolicy({ maxSwapCostBps: 25 });
    await expect(store.savePortfolio(previous, null, DEFAULT_POLICY)).rejects.toThrow(/changed/);
    const policy = store.readPolicy();
    await store.savePortfolio(previous, null, policy);
    await expect(store.savePortfolio(previous, previous, policy)).rejects.toThrow(/changed/);
  });
});

describe("real mandate research with the immutable snapshot", () => {
  it("selects on training only, starts in stock units and checks held-out returns against the original quantity", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "");
    const rows = await market.discover(mint, DEFAULT_POLICY, false);
    expect(rows.rows.map(row => row.poolAddress).sort()).toEqual([TRACKED_POOLS[3].address, address].sort());
    const { researchMandate } = await import("../src/server/strategist");
    const { mandate, amount, stopLossPct } = start;
    const report = await researchMandate({ mint, mandate, amount, stopLossPct }, address, DEFAULT_POLICY, undefined, true);
    const selected = report.card!;
    expect(report.model).toBeNull();
    expect(report.trials).toHaveLength(3);
    expect(selected.train.candidatePnlUsd).toBe(Math.max(...report.trials.map(t => t.train.candidatePnlUsd)));
    expect(selected.train.toTs).toBe(selected.test.fromTs);
    expect(selected.test.startingCapitalUsd).toBeCloseTo(20346.62, 2);
    expect(selected.test.holdPnlUsd).toBeCloseTo(-7595.88, 2);
    expect(selected.gates.some(g => g.details.includes("original stock amount"))).toBe(true);
    expect(selected.verdict).toBe("rejected");
    expect((await market.inventory(start, undefined)).priceUsd).toBeGreaterThan(0);
  }, 30000);
});
