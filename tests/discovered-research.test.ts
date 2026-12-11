import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import directory from "../data/assets/solana.json";
import { TRACKED_POOLS } from "../src/lib/pools";
import * as cg from "../src/server/coingecko";
import * as equity from "../src/server/equity-ref";
import * as meteora from "../src/server/meteora-api";
import * as market from "../src/server/portfolio-market";
import { runPortfolio, verifyPortfolioStudy } from "../src/server/portfolio";
import { collectHistory, restoreHistory } from "../src/server/research-history";
import { createRuntimeStore } from "../src/server/runtime-store";
import * as privy from "../src/solana/privy";

const asset = { ...directory.assets.find(a => a.id === "apple-xstock")!, decimals: 8, precisionLimited: false };
const address = "2s5iKM6SXLcF7gxJSzKGoYpcT1e2vB1Kcj8H6i54QuF6";
const start = { action: "start", wallet: null, mint: asset.mint, mandate: "preserve", amount: 10, stopLossPct: 10 } as const;
const end = Date.parse("2026-12-11T20:00Z") / 1000;
const tokenX = { address: asset.mint, decimals: 8, symbol: asset.symbol };
const tokenY = TRACKED_POOLS[0].tokenY;
const source = { endpoint: "fixture", fetchedAt: new Date(end * 1000).toISOString() };
const link = (id: string) => ({ data: { id } });
const ohlc = { low: 99, open: 100, close: 100, high: 101 };
let root: string;
let store: ReturnType<typeof createRuntimeStore>;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-study-"));
  store = createRuntimeStore(root);
  vi.spyOn(Date, "now").mockReturnValue(end * 1000 + 1234);
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENCODE_GO_API_KEY", "OPENCODE_API_KEY", "STRATEGIST_PROVIDER"]) vi.stubEnv(name, "");
  vi.stubEnv("COINGECKO_API_KEY", "test");
  vi.stubGlobal("fetch", vi.fn());
  vi.spyOn(privy, "getProposalOwner").mockReturnValue(undefined);
  vi.spyOn(market, "simulationAsset").mockResolvedValue(asset);
  vi.spyOn(market, "inventory").mockResolvedValue({ base: 10, priceUsd: 100, quoteUsd: 0, outside: {}, values: {}, positions: {}, asOf: source.fetchedAt });
  vi.spyOn(market, "discover").mockResolvedValue({ caps: new Map([[address, 9999]]), rows: [{
    poolName: "Test pool", poolAddress: address, score: 99, tier: "recommended", reason: "", source: "fixture",
    action: "idle", allocatedAmount: 0, currentUsd: 0, lpFeeRate: 0.001, tvlUsd: 100000,
  }] });
  // The requested mint is the quote in the CoinGecko response.
  vi.spyOn(cg, "fetchPoolMeta").mockResolvedValue({ ...source, data: {
    id: "solana_" + address, type: "pool", attributes: { name: "Test pool", address, pool_created_at: new Date((end - 100 * 3600) * 1000).toISOString() },
    relationships: { dex: link("meteora"), base_token: link("solana_" + tokenY.address), quote_token: link("solana_" + asset.mint) },
    included: [tokenX, tokenY].map(attributes => ({ id: "solana_" + attributes.address, attributes })),
  } });
  vi.spyOn(meteora, "fetchMeteoraPool").mockResolvedValue({ ...source, data: {
    address, name: "Test pool", tokenX, tokenY, binStep: 20, baseFeePct: 0.2, dynamicFeePct: 0.2, protocolFeePct: 10,
    currentPrice: 100, tvlUsd: 100000, fees24hUsd: 2, volume24hUsd: 1000,
  } });
  vi.spyOn(cg, "fetchPoolOhlcv").mockResolvedValue({ ...source, data: Array.from({ length: 101 }, (_, i) =>
    ({ ts: end - (100 - i) * 3600, ...ohlc, volumeUsd: i === 10 ? 0 : 1000 })) });
  vi.spyOn(cg, "fetchPoolTrades").mockResolvedValue({ ...source, data: [] });
  vi.spyOn(cg, "fetchLiquidityEvents").mockResolvedValue({ ...source, supported: false, status: 400, events: [] });
  vi.spyOn(cg, "fetchRwaDetail").mockResolvedValue({ ...source, data: { asset_type: "stock", id: "apple", symbol: "aapl", name: "Apple",
    tokens: [{ id: asset.id, platforms: { solana: asset.mint } }] } });
  vi.spyOn(equity, "fetchYahooEquityBars").mockResolvedValue({ ...source, data: [{ ...ohlc, ts: end - 3600, session: "regular" }] });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});

it("pins a replay once, excludes empty and unfinished hours and never authorizes a new mint", async () => {
  const policy = store.readPolicy();
  const result = await runPortfolio(start, store);
  const plan = result.portfolio!;
  expect(plan).toMatchObject({ idleAmount: 10, watchOnly: true, status: "idle",
    research: { mode: "offline", verdict: "rejected", history: { reference: "AAPL", trainingHours: 59, testHours: 40 } } });
  expect(result).not.toHaveProperty("proposals");
  expect(JSON.stringify(result)).not.toContain("gzip");
  const record = store.readPortfolio()!;
  expect(record.reports).toEqual({});
  const { archive, report } = record.study!;
  expect(report.trials).toHaveLength(3);
  expect(report.researchOnly).toBe(true);
  expect(report.card?.gates).toContainEqual(expect.objectContaining({ id: "sample", passed: false }));
  expect(restoreHistory(archive, asset.mint, address).pools[0].ohlcvUsd).toHaveLength(99);
  expect(() => restoreHistory({ ...archive, sha256: "bad" }, asset.mint, address)).toThrow(/hash/);
  expect(() => restoreHistory(archive, tokenY.address, address)).toThrow(/identity/);
  expect(cg.fetchPoolOhlcv).toHaveBeenCalledWith(address, "hour", expect.objectContaining({ token: "quote", beforeTimestamp: end - 1 }));
  const check = await runPortfolio({ action: "check", id: plan.id }, store);
  expect(check.portfolio?.research).toEqual(plan.research);
  expect(cg.fetchPoolMeta).toHaveBeenCalledTimes(1);
  expect(store.readPolicy()).toEqual(policy);
  expect(verifyPortfolioStudy(store)).toEqual({ snapshotSha256: archive.sha256, trials: 3, verdict: "rejected" });
  record.study!.report.card!.test.candidatePnlUsd += 1;
  await fs.writeFile(path.join(root, "portfolio.json"), JSON.stringify(record));
  expect(() => verifyPortfolioStudy(store)).toThrow(/scorecard/);
  expect(fetch).not.toHaveBeenCalled();
});

it("gives the model training results only and independently checks the nominated design", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  const trial = (equitySession: string) => Response.json({ stop_reason: "tool_use", content: [{
    type: "tool_use", id: equitySession, name: "simulate_strategy_proposal", input: {
      poolAddress: address, title: equitySession, overrides: { blueprint: { equitySession, entry: "immediate", range: "centered", recenter: "anchor" } },
    },
  }] });
  vi.mocked(fetch).mockResolvedValueOnce(trial("regular_only")).mockResolvedValueOnce(trial("confirmed_post"))
    .mockResolvedValueOnce(Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({
      selectedTrialId: 2, rationale: "Compare a longer session.",
    }) }] }));
  const { portfolio } = await runPortfolio(start, store);
  expect(portfolio?.research).toMatchObject({ mode: "ai", verdict: "rejected", history: { selected: "confirmed_post", fallback: null } });
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body));
  const result = JSON.parse(body.messages.at(-1).content[0].content);
  expect(result).toEqual({ trialId: 2, ...store.readPortfolio()!.study!.report.card!.train });
  expect(result).not.toHaveProperty("test");
  expect(store.readPortfolio()!.reports).toEqual({});
  expect(verifyPortfolioStudy(store).trials).toBe(2);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("uses pool-only designs for unverified stock identities and labels failed model calls", async () => {
  vi.mocked(cg.fetchRwaDetail).mockResolvedValue({ ...source, data: { asset_type: "stock", id: "apple", symbol: "aapl", name: "Apple",
    tokens: [{ id: asset.id, platforms: { solana: tokenY.address } }] } });
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  vi.mocked(fetch).mockResolvedValue(Response.json({}, { status: 401 }));
  const { portfolio } = await runPortfolio(start, store);
  expect(portfolio?.research).toMatchObject({ mode: "offline", history: { reference: null, fallback: expect.any(String) } });
  expect(equity.fetchYahooEquityBars).not.toHaveBeenCalled();
  expect(store.readPortfolio()!.study!.report.card!.overrides.blueprint).not.toHaveProperty("equitySession");
});

it("backs off after a source failure and honors a stop before retrying", async () => {
  vi.mocked(meteora.fetchMeteoraPool).mockRejectedValue(new Error("upstream unavailable"));
  const { portfolio } = await runPortfolio(start, store);
  expect(portfolio?.reason).toMatch(/retry/);
  const check = { action: "check", id: portfolio!.id } as const;
  await runPortfolio(check, store);
  vi.mocked(Date.now).mockReturnValue((end + 7200) * 1000);
  vi.mocked(market.inventory).mockResolvedValue({ ...(await market.inventory(start, undefined)), priceUsd: 89 });
  expect((await runPortfolio(check, store)).portfolio?.status).toBe("stopped");
  expect(meteora.fetchMeteoraPool).toHaveBeenCalledTimes(1);
  expect(store.readPortfolio()?.study).toBeUndefined();
});

it("rejects mismatched asset precision before requesting candles", async () => {
  await expect(collectHistory({ ...asset, decimals: 6 }, address)).rejects.toThrow(/mint mismatch/);
  expect(cg.fetchPoolOhlcv).not.toHaveBeenCalled();
});

it("reserves one model run across concurrent starts and a watcher tick", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  vi.mocked(fetch).mockImplementation(async () => {
    const current = store.readPortfolio()!;
    expect(current.researchMode).toBe("running");
    await runPortfolio({ action: "check", id: current.plan.id }, store);
    return Response.json({}, { status: 401 });
  });
  const runs = await Promise.allSettled([runPortfolio(start, store), runPortfolio(start, store)]);
  expect(runs.filter(run => run.status === "fulfilled")).toHaveLength(1);
  expect(store.readPortfolio()?.study?.report.fallback).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("allows a delayed discovery without enabling a newly added provider on an offline plan", async () => {
  vi.mocked(market.discover).mockResolvedValueOnce({ rows: [], caps: new Map() });
  const { portfolio } = await runPortfolio(start, store);
  expect(portfolio?.research).toBeNull();
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  const check = await runPortfolio({ action: "check", id: portfolio!.id }, store);
  expect(check.portfolio?.research).toMatchObject({ mode: "offline", history: { fallback: null } });
  expect(fetch).not.toHaveBeenCalled();
});
