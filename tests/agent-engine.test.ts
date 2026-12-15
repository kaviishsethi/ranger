import fs from "node:fs/promises";
import os from "node:os";
import pathModule from "node:path";
import { Keypair, Transaction, type Connection } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as postAgentRun } from "../src/app/api/agent/run/route";
import { GET as getOverviewResponse } from "../src/app/api/overview/route";
import { GET as getPositionsResponse } from "../src/app/api/positions/route";
import { GET as getReceiptsResponse } from "../src/app/api/receipts/route";
import {
  type AgentState, type ManagedPosition, agentEquityUsd, createAgentState, evaluatePositionStep, stockMarketRule,
} from "../src/engine/agent";
import { openPosition } from "../src/engine/lp-math";
import { DEFAULT_POLICY, validateLiveEligibility } from "../src/engine/policy";
import { rangeWidths } from "../src/engine/strategy";
import { evaluateSignals } from "../src/engine/signals";
import { getPoolByAddress, TRACKED_POOLS } from "../src/lib/pools";
import type { MarketFrame, PairBar, PolicyConfig, PoolDescriptor } from "../src/lib/types";
import * as proposals from "../src/server/agent-proposal";
import { runAgentCycle, type RunAgentOptions } from "../src/server/agent-runner";
import { getScorecard } from "../src/server/dashboard-data";
import * as markets from "../src/server/live-market";
import { createRuntimeStore, RuntimeInputError, runtimeStore } from "../src/server/runtime-store";
import * as dlmm from "../src/solana/meteora-dlmm";
import * as privy from "../src/solana/privy";
import * as rpc from "../src/solana/rpc";

const policy: PolicyConfig = { ...DEFAULT_POLICY };
const hour = 3600;
const sec = (iso: string) => Date.parse(iso) / 1000;
const pool = (address: string) => getPoolByAddress(address) as PoolDescriptor;
const SOL_USDC = pool("HTvjzsfX3yU6BUodCjZ5vZkUrAxMDTrBs3CJaq43ashR");
const NVDAX_USDC = pool("8Xx3VeN92DsZksHs2nXMiJUcR5JBofqmbXqacoeUTj2g");
const PRO = pool("FWzg1EHRPniBpHsNvWdZuatCUkEr5ErwHovdMni4qMaS");
const src = (endpoint: string) => ({ endpoint, fetchedAt: "2026-12-10T19:54:27.000Z" });

/** Hourly bars ending so that the last bar closes at `decisionTs`. */
function path(decisionTs: number, closes: readonly number[], volumeUsd: number | readonly number[] = 50_000): PairBar[] {
  const start = decisionTs - closes.length * hour;
  return closes.map((close, i) => ({
    ts: start + i * hour, open: close, high: close * 1.001, low: close * 0.999, close,
    volumeUsd: typeof volumeUsd === "number" ? volumeUsd : volumeUsd[i], quoteUsd: 1, usdClose: close, synthetic: false,
  }));
}

function frame(p: PoolDescriptor, bars: PairBar[], extra: Partial<MarketFrame> = {}): MarketFrame {
  const bar = bars[bars.length - 1];
  return {
    pool: p, mode: "replay", ts: bar.ts + hour, bar, history: bars.slice(-96), poolTvlUsd: 2_000_000,
    fees: { swapFeeRate: 0.0001, lpFeeRate: 0.000095, quoteConversionRate: 0, binStep: 1, detail: "test" },
    liquidityEvents: { supported: false, status: 400, events: [], ...src("https://pro-api.coingecko.com/liquidity_events") },
    trades: [], insights: [],
    equity: p.equityTicker ? {
      ticker: p.equityTicker, ...src("https://query1.finance.yahoo.com/v8/finance/chart/NVDA"),
      lastRegularClose: { ts: bar.ts - hour, open: bar.usdClose, high: bar.usdClose, low: bar.usdClose, close: bar.usdClose, session: "regular" },
      latestExtended: null,
    } : undefined,
    sources: {
      ohlcv: src("https://pro-api.coingecko.com/ohlcv/hour"), meteora: src("https://dlmm.datapi.meteora.ag/pools/x"),
      trades: src("https://pro-api.coingecko.com/trades"),
    },
    ...extra,
  };
}

/** Steps the engine over consecutive decision times, extending one price path. */
function run(p: PoolDescriptor, state: AgentState, firstDecision: number, closes: number[], history = 30, volume = 50_000) {
  const all = path(firstDecision + (closes.length - 1) * hour, [...new Array(history).fill(closes[0]), ...closes], volume);
  const steps = [];
  for (let i = 0; i < closes.length; i++) {
    const step = evaluatePositionStep(state, frame(p, all.slice(0, history + i + 1)), policy);
    state = step.nextState;
    steps.push(step);
  }
  return { state, steps };
}

describe("mainnet agent API", () => {
  let directory: string;
  let store: ReturnType<typeof createRuntimeStore>;
  const runRequest = (body: object) => new Request("http://localhost/api/agent/run", {
    method: "POST", body: JSON.stringify(body),
  });
  const receiptsRequest = (query = "") => getReceiptsResponse(new Request(`http://localhost/api/receipts${query}`));

  beforeEach(async () => {
    directory = await fs.mkdtemp(pathModule.join(os.tmpdir(), "ranger-agent-"));
    store = createRuntimeStore(directory);
    vi.spyOn(runtimeStore, "readState").mockImplementation(store.readState);
    vi.spyOn(runtimeStore, "readPolicy").mockImplementation(store.readPolicy);
    vi.spyOn(runtimeStore, "readReceipts").mockImplementation(store.readReceipts);
    vi.spyOn(runtimeStore, "commitCycle").mockImplementation(store.commitCycle);
    vi.spyOn(privy, "getProposalOwner").mockReturnValue(undefined);
    vi.stubEnv("LIVE_TRADING_ENABLED", "false");
    vi.stubEnv("SOLANA_MANAGED_POSITIONS", "");
    vi.stubEnv("SOLANA_POSITION_SIGNERS", "");
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-02-04T16:15:00Z"));
    vi.spyOn(markets, "createLiveMarketReader").mockImplementation((ts) => async (pool, mode) => ({
      frame: frame(pool, path(ts, new Array(51).fill(100)), { mode }),
      evidence: [], sourceIssues: [], currentPrice: 101,
    }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it("rejects the removed mode and defaults to persisting a mainnet proposal", async () => {
    const rejected = await postAgentRun(runRequest({ mode: "simulate" }));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error: "Invalid execution mode." });
    await expect(runAgentCycle({ mode: "simulate" } as unknown as RunAgentOptions, store)).rejects.toBeInstanceOf(RuntimeInputError);
    expect(markets.createLiveMarketReader).not.toHaveBeenCalled();

    const before = await (await getPositionsResponse()).json();
    expect(before.updatedAt).toBeNull();
    expect(before.positions).toHaveLength(TRACKED_POOLS.length);
    for (const position of before.positions) {
      expect(position).toMatchObject({
        status: "unchecked", source: "live", ts: null, currentPrice: null, quoteUsd: null, usdClose: null,
        lowerPrice: null, upperPrice: null, lowerBinId: null, upperBinId: null, halfWidthPct: null,
        distanceToEdgePct: null, deployedUsd: null, stockSpreadPct: null, lastRegularCloseUsd: null,
        liquidityEventsSupported: false,
      });
      expect(position).not.toHaveProperty("replayStats");
      expect(position).not.toHaveProperty("replayState");
    }
    expect(await (await receiptsRequest()).json()).toEqual({ receipts: [], total: 0 });

    const response = await postAgentRun(runRequest({ poolAddresses: [SOL_USDC.address] }));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ mode: "propose", execution: "unsigned", evaluated: 1, errors: [] });
    expect(result.receipts[0]).toMatchObject({ mode: "propose", action: { kind: "open" }, proposal: { status: "incomplete" } });
    expect(store.readState().markets[SOL_USDC.address]).toMatchObject({ currentPrice: 101, poolTvlUsd: 2_000_000 });
    expect(store.readState().positions[SOL_USDC.address].status).toBe("active");
    const latest = await (await getPositionsResponse()).json();
    expect(latest.updatedAt).toBe(result.finishedAt);
    expect(latest.positions[0]).toMatchObject({ source: "live", status: "active", currentPrice: 101 });
    expect(latest.positions[1]).toMatchObject({ status: "unchecked", currentPrice: null });
    expect(await (await getOverviewResponse()).json()).toMatchObject({
      execution: { ownerConfigured: false, liveTradingEnabled: false },
      runtime: { poolCount: TRACKED_POOLS.length, checkedPools: 1, activePositions: 1, receiptCount: 1 },
    });

    const { mistakesAudit } = await getScorecard();
    const id = mistakesAudit.topWins[0].receiptId;
    expect(await (await receiptsRequest()).json()).toMatchObject({ total: 1, receipts: [{ source: "runtime", mode: "propose" }] });
    expect(await (await receiptsRequest(`?id=${id}`)).json()).toEqual({ receipts: [], total: 0 });
    for (const source of ["replay", "all"]) {
      expect(await (await receiptsRequest(`?id=${id}&source=${source}`)).json()).toMatchObject({
        total: 1, receipts: [{ id, source: "replay", audit: { receiptId: id } }],
      });
    }
  });

  it("evaluates the owner's on-chain range and saves the observed range when proposing a change", async () => {
    const owner = Keypair.generate().publicKey;
    const publicKey = Keypair.generate().publicKey;
    vi.mocked(privy.getProposalOwner).mockReturnValue(owner);
    const positions = vi.spyOn(dlmm, "fetchDlmmOwnerPositions").mockResolvedValue({
      data: [{ publicKey, lowerBinId: 100, upperBinId: 200, lowerPrice: 45, upperPrice: 55,
        totalXAmount: "0", totalYAmount: "4000000000", withdrawableXAmount: 0n, withdrawableYAmount: 3_999_000_000n,
        lastUpdatedAt: null }],
      ...src("https://api.mainnet-beta.solana.com"),
    });
    const build = vi.spyOn(proposals, "buildUnsignedProposal").mockResolvedValue({ status: "unsigned", transactions: [] });

    const result = await runAgentCycle({ poolAddresses: [SOL_USDC.address] }, store);
    expect(result.errors).toEqual([]);
    expect(positions).toHaveBeenCalledWith(SOL_USDC.address, owner);
    expect(build).toHaveBeenCalledWith(expect.objectContaining({
      frame: expect.objectContaining({ mode: "live" }),
      receipt: expect.objectContaining({ action: expect.objectContaining({ kind: "recenter" }) }),
      context: expect.objectContaining({ managedPositions: [publicKey], withdrawable: { x: 0n, y: 3_999_000_000n } }),
    }));
    expect(store.readState().positions[SOL_USDC.address]).toMatchObject({
      status: "active", position: { lowerBinId: 100, upperBinId: 200, lowerPrice: 45, upperPrice: 55, entryValueUsd: 4000 },
    });
    expect(store.readState().markets[SOL_USDC.address].evidence).toContainEqual(expect.objectContaining({ label: "owner_position" }));
  });

  it("records a scheduled check's receipt only when the pool's action changes", async () => {
    const first = await runAgentCycle({ poolAddresses: [SOL_USDC.address], onlyChanges: true }, store);
    expect(first.receipts).toMatchObject([{ action: { kind: "open" } }]);
    const again = await runAgentCycle({ poolAddresses: [SOL_USDC.address], onlyChanges: true }, store);
    expect(again).toMatchObject({ evaluated: 1, errors: [], receipts: [] });
    expect(store.readReceipts()).toHaveLength(1);
    expect((await (await getPositionsResponse()).json()).updatedAt).toBe(again.finishedAt);
  });

  it("reports an owner RPC failure and falls back to configured position keys", async () => {
    const owner = Keypair.generate().publicKey;
    const configured = Keypair.generate().publicKey;
    vi.mocked(privy.getProposalOwner).mockReturnValue(owner);
    vi.stubEnv("SOLANA_MANAGED_POSITIONS", JSON.stringify({ [SOL_USDC.address]: [configured.toBase58()] }));
    vi.spyOn(dlmm, "fetchDlmmOwnerPositions").mockRejectedValue(new Error("unavailable"));
    const build = vi.spyOn(proposals, "buildUnsignedProposal").mockResolvedValue({ status: "incomplete", transactions: [] });

    const result = await runAgentCycle({ poolAddresses: [SOL_USDC.address] }, store);
    expect(result).toMatchObject({ evaluated: 1, errors: [], sourceIssues: [{
      poolAddress: SOL_USDC.address, messages: ["Solana RPC could not read the owner's DLMM positions."],
    }] });
    expect(build).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({ managedPositions: [configured], positionReadFailed: true }),
    }));
    expect(store.readState().markets[SOL_USDC.address].currentPrice).toBe(101);
  });

  it("proposes a memo for a stock paused by policy and rejects live signing for it", async () => {
    const owner = Keypair.generate().publicKey;
    vi.mocked(privy.getProposalOwner).mockReturnValue(owner);
    vi.spyOn(dlmm, "fetchDlmmOwnerPositions").mockResolvedValue({ data: [], ...src("https://api.mainnet-beta.solana.com") });
    vi.spyOn(rpc, "createSolanaConnection").mockReturnValue({
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: Keypair.generate().publicKey.toBase58() }),
    } as unknown as Connection);
    await store.updatePolicy({ allowTokenizedStocksLive: false });
    const poolAddresses = [NVDAX_USDC.address];
    const result = await runAgentCycle({ poolAddresses }, store);
    expect(result.errors).toEqual([]);
    expect(result.receipts[0]).toMatchObject({
      action: { kind: "skip_policy" }, proposal: { status: "memo_only", transactions: [{ kind: "memo" }] },
    });
    expect(store.readState().positions[NVDAX_USDC.address].status).toBe("blocked");
    expect((await postAgentRun(runRequest({ mode: "live", poolAddresses }))).status).toBe(403);
  });

  it("uses Privy for a gated live receipt while preserving the mainnet market check", async () => {
    const payer = Keypair.generate();
    vi.mocked(privy.getProposalOwner).mockReturnValue(payer.publicKey);
    vi.spyOn(privy, "isPrivySignerConfigured").mockReturnValue(true);
    vi.spyOn(dlmm, "fetchDlmmOwnerPositions").mockResolvedValue({ data: [], ...src("https://api.mainnet-beta.solana.com") });
    vi.spyOn(rpc, "createSolanaConnection").mockReturnValue({
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: Keypair.generate().publicKey.toBase58() }),
    } as unknown as Connection);
    const sign = vi.spyOn(privy, "signSolanaTxWithPrivy").mockImplementation(async (_wallet, base64Tx) => {
      const tx = Transaction.from(Buffer.from(base64Tx, "base64"));
      tx.sign(payer);
      return tx.serialize().toString("base64");
    });
    const poolAddresses = [SOL_USDC.address];
    expect((await postAgentRun(runRequest({ mode: "live", poolAddresses }))).status).toBe(403);
    expect(sign).not.toHaveBeenCalled();

    vi.stubEnv("LIVE_TRADING_ENABLED", "true");
    await store.updatePolicy({ maxSwapCostBps: 0 });
    const result = await runAgentCycle({ mode: "live", poolAddresses }, store);
    expect(result).toMatchObject({ mode: "live", execution: "signed", evaluated: 1, errors: [] });
    const transaction = result.receipts[0]?.proposal?.transactions[0];
    expect(transaction).toMatchObject({ kind: "memo", signedBase64Tx: expect.any(String) });
    expect(sign).toHaveBeenCalledOnce();
    expect(Transaction.from(Buffer.from(transaction!.signedBase64Tx!, "base64")).verifySignatures()).toBe(true);
    expect(store.readState().markets[SOL_USDC.address].currentPrice).toBe(101);
  });
});

describe("policy", () => {
  it("ships the owner's default limits with tokenized stocks enabled", () => {
    expect(DEFAULT_POLICY.allowedPoolAddresses).toHaveLength(11);
    expect(DEFAULT_POLICY).toMatchObject({
      maxCapitalPerPoolUsd: 10_000, minRebalanceIntervalSec: 43_200, maxSwapCostBps: 50, volatilityLookbackHours: 48,
      rangeSigmaMultiplier: 2, minHalfWidthPct: 4, maxHalfWidthPct: 25, allowTokenizedStocksLive: true,
      preCloseParkMinutes: 60, reopenSettleMinutes: 30, maxClosedSpreadPct: 2.5, maxSourceDisagreementPct: 8,
      maxLiquidityOutflowPct: 15, minDailyVolumeUsd: 500,
    });
    expect(Object.isFrozen(DEFAULT_POLICY)).toBe(true);
  });

  it("lets the owner disable live stock eligibility while keeping replay available", () => {
    const stockDisabled = { ...policy, allowTokenizedStocksLive: false };
    expect(validateLiveEligibility(NVDAX_USDC, "live", policy).allowed).toBe(true);
    expect(validateLiveEligibility(NVDAX_USDC, "live", stockDisabled)).toMatchObject({
      allowed: false, code: "tokenized_stock_live_locked",
      reason: "Tokenized-stock live execution is disabled in owner policy (allowTokenizedStocksLive=false).",
    });
    expect(validateLiveEligibility(NVDAX_USDC, "replay", stockDisabled).allowed).toBe(true);
    expect(validateLiveEligibility(SOL_USDC, "live", stockDisabled).allowed).toBe(true);
    expect(validateLiveEligibility(SOL_USDC, "live", { ...policy, allowedPoolAddresses: [] }).code).toBe("pool_not_allowed");
  });

  it("opens an eligible stock pool in live mode and skips it when the owner disables stock execution", () => {
    const bars = path(sec("2026-02-04T16:00:00Z"), new Array(30).fill(100));
    const live = frame(NVDAX_USDC, bars, { mode: "live" });
    const funded = createAgentState(NVDAX_USDC.address, 0, { x: 50, y: 5_000 });
    const opened = evaluatePositionStep(funded, live, policy);
    expect(opened.action.kind).toBe("open");
    expect(opened.nextState.position).not.toBeNull();
    const skipped = evaluatePositionStep(funded, live, { ...policy, allowTokenizedStocksLive: false });
    expect(skipped.action.kind).toBe("skip_policy");
    expect(skipped.receipt?.reason).toContain("allowTokenizedStocksLive=false");
    expect(skipped.nextState.position).toBeNull();
    expect(skipped.nextState.ledger.swapCostsUsd).toBe(0);
  });
});

describe("crypto range management", () => {
  const t0 = sec("2026-03-02T00:00:00Z");

  it("opens with a receipt that carries endpoints, numbers and a memo", () => {
    const { steps } = run(SOL_USDC, createAgentState(SOL_USDC.address, 10_000), t0, [100]);
    const receipt = steps[0].receipt;
    expect(steps[0].action.kind).toBe("open");
    expect(receipt?.memo).toMatch(/^ranger\|v1\|HTvjzsfX\|open\|\d+\|-?\d+:-?\d+\|open$/);
    const labels = receipt?.evidence.map((item) => item.label);
    expect(labels).toEqual(expect.arrayContaining(["pool_config_and_plan", "liquidity_events", "ohlcv_hour"]));
    const liquidity = receipt?.evidence.find((item) => item.label === "liquidity_events");
    expect(liquidity?.values).toEqual({ liquidityEventsSupported: false, httpStatus: 400 });
    expect(receipt?.evidence.every((item) => item.endpoint.startsWith("https://"))).toBe(true);
    // Swap cost is the only loss at entry.
    expect(steps[0].marks.equityUsd).toBeCloseTo(10_000 - steps[0].nextState.ledger.swapCostsUsd, 6);
  });

  it("opens from a 50/50 token endowment without a USDC entry swap", () => {
    const endowment = { x: 50, y: 5_000 };
    const funded = run(SOL_USDC, createAgentState(SOL_USDC.address, 0, endowment), t0, [100]).steps[0];
    const fromCash = run(SOL_USDC, createAgentState(SOL_USDC.address, 10_000), t0, [100]).steps[0];
    expect(funded.action.kind).toBe("open");
    expect(funded.nextState.cashUsd).toBe(0);
    expect(funded.nextState.idle).toBeNull();
    const cost = funded.nextState.ledger.swapCostsUsd;
    expect(cost).toBeGreaterThan(0);
    expect(cost).toBeLessThan(0.05 * fromCash.nextState.ledger.swapCostsUsd);
    expect(funded.marks.equityUsd).toBeCloseTo(10_000 - cost, 6);
  });

  it("enters a high-fee pool from the endowment where a USDC entry breaches the cost cap", () => {
    const bars = path(t0, new Array(30).fill(100));
    const pricey = frame(SOL_USDC, bars, { fees: { ...frame(SOL_USDC, bars).fees, swapFeeRate: 0.01, quoteConversionRate: 0.0005 } });
    expect(evaluatePositionStep(createAgentState(SOL_USDC.address, 10_000), pricey, policy).action.kind).toBe("skip_policy");
    const step = evaluatePositionStep(createAgentState(SOL_USDC.address, 0, { x: 50, y: 5_000 }), pricey, policy);
    expect(step.action.kind).toBe("open");
    expect(step.nextState.ledger.swapCostsUsd).toBeLessThan(10_000 * 5 / 10_000);
  });

  it("never recenters inside the range or within 0.5% of it, then recenters after the 12h cooldown", () => {
    const { steps } = run(SOL_USDC, createAgentState(SOL_USDC.address, 10_000), t0,
      [100, 100, 104.3, 106, ...new Array(10).fill(106)]);
    const opened = steps[0].nextState.position!;
    // ±4% minimum half-width: 104.3 is past the upper edge but inside the 0.5% hysteresis band.
    expect(opened.upperPrice).toBeLessThan(104.3);
    expect(104.3).toBeLessThan(opened.upperPrice * 1.005);
    const kinds = steps.map((s) => s.action.kind);
    expect(kinds).toEqual(["open", "hold", "hold", "skip_policy", ...new Array(8).fill("hold"), "recenter", "hold"]);
    expect(steps[1].receipt).toBeNull();
    expect(steps[2].receipt).toBeNull();
    expect(steps[3].receipt?.reason).toMatch(/by more than 0\.5%.*cooldown 12h/);
    const recenter = steps[12];
    expect(recenter.receipt?.memo).toMatch(/\|out_of_range$/);
    const position = recenter.nextState.position;
    expect(position && position.lowerPrice < 106 && position.upperPrice > 106).toBe(true);
    const cost = recenter.nextState.ledger.swapCostsUsd - steps[11].nextState.ledger.swapCostsUsd;
    expect(cost).toBeGreaterThan(0);
    expect(recenter.marks.equityUsd).toBeCloseTo(recenter.marks.preActionEquityUsd - cost, 6);
  });

  it("refuses discretionary swaps above the cost cap", () => {
    const bars = path(t0, new Array(30).fill(100));
    const thin = frame(SOL_USDC, bars, { poolTvlUsd: 1_000, fees: { ...frame(SOL_USDC, bars).fees, swapFeeRate: 0.01 } });
    const step = evaluatePositionStep(createAgentState(SOL_USDC.address, 10_000), thin, policy);
    expect(step.action.kind).toBe("skip_policy");
    expect(step.receipt?.reason).toMatch(/bps .*cap 50 bps/);
    expect(step.nextState.cashUsd).toBe(10_000);
  });

  it("exits on a volume drought, stays out while it lasts and re-enters after recovery", () => {
    const decisions = 60;
    const volume = Array.from({ length: 30 + decisions }, (_, i) => (i >= 35 && i < 70 ? 0 : 5_000));
    const all = path(t0 + (decisions - 1) * hour, new Array(30 + decisions).fill(100), volume);
    let state = createAgentState(SOL_USDC.address, 10_000);
    const kinds: string[] = [];
    for (let i = 0; i < decisions; i++) {
      const step = evaluatePositionStep(state, frame(SOL_USDC, all.slice(0, 31 + i)), policy);
      state = step.nextState;
      kinds.push(step.action.kind);
    }
    const exit = kinds.indexOf("exit_danger");
    const reopen = kinds.lastIndexOf("open");
    expect(exit).toBeGreaterThan(0);
    expect(reopen).toBeGreaterThan(exit);
    expect(kinds.slice(exit + 1, reopen).every((kind) => kind === "hold")).toBe(true);
    expect(state.status).toBe("active");
  });

  it("is pure and deterministic", () => {
    const initial = createAgentState(SOL_USDC.address, 10_000);
    const snapshot = JSON.stringify(initial);
    const a = run(SOL_USDC, initial, t0, [100, 103, 97, 104, 101]);
    const b = run(SOL_USDC, initial, t0, [100, 103, 97, 104, 101]);
    expect(JSON.stringify(initial)).toBe(snapshot);
    expect(JSON.stringify(a.steps)).toBe(JSON.stringify(b.steps));
  });
});

describe("danger signals", () => {
  const t0 = sec("2026-12-07T12:00:00Z");

  it("exits a DLMM Pro pool to USDC on a large liquidity outflow", () => {
    const bars = path(t0, new Array(30).fill(100));
    const opened = evaluatePositionStep(createAgentState(PRO.address, 10_000), frame(PRO, bars), policy).nextState;
    const next = path(t0 + hour, new Array(31).fill(100));
    const outflow = frame(PRO, next, {
      poolTvlUsd: 1_000_000,
      liquidityEvents: {
        supported: true, status: 200, ...src("https://pro-api.coingecko.com/liquidity_events"),
        events: [{ txHash: "t", blockNumber: 1, ts: t0 + 600, kind: "remove", volumeUsd: 300_000, baseAmount: 1, quoteAmount: 1, fromAddress: "a" }],
      },
    });
    const step = evaluatePositionStep(opened, outflow, policy);
    expect(step.action.kind).toBe("exit_danger");
    expect(step.receipt?.reason).toMatch(/to USDC/);
    expect(step.receipt?.reason).toMatch(/23\.1% of pool, limit 15%/);
    expect(step.nextState.position).toBeNull();
    expect(step.nextState.cashUsd).toBeGreaterThan(9_900);
  });

  it("flags a wick shock and a drawdown into thin volume", () => {
    const closes = [...new Array(40).fill(1), ...new Array(9).fill(0.7)];
    const volume = closes.map((_, i) => (i < 25 ? 2_000 : 100));
    const bars = path(t0, closes, volume);
    bars[bars.length - 1] = { ...bars[bars.length - 1], high: 0.95, low: 0.6 };
    const kinds = evaluateSignals(frame(SOL_USDC, bars), policy).dangers.map((d) => d.kind);
    expect(kinds).toEqual(expect.arrayContaining(["wick_shock", "drawdown_illiquid"]));
  });

  it("does not raise drought before a full day of history exists", () => {
    const signals = evaluateSignals(frame(SOL_USDC, path(t0, [1, 1, 1], 0)), policy);
    expect(signals.metadata.trailing24hVolumeUsd).toBeNull();
    expect(signals.dangers).toHaveLength(0);
  });
});

describe("tokenized-stock market hours", () => {
  it("classifies the session for a decision time", () => {
    expect(stockMarketRule(Date.parse("2026-02-04T20:00:00Z"), policy).rule).toBe("pre_close");
    expect(stockMarketRule(Date.parse("2026-02-06T20:00:00Z"), policy).rule).toBe("park");
    expect(stockMarketRule(Date.parse("2026-02-07T18:00:00Z"), policy).rule).toBe("park");
    expect(stockMarketRule(Date.parse("2026-02-09T14:00:00Z"), policy).rule).toBe("park");
    expect(stockMarketRule(Date.parse("2026-02-09T14:45:00Z"), policy).rule).toBe("settling");
    expect(stockMarketRule(Date.parse("2026-02-09T15:00:00Z"), policy).rule).toBe("open");
    expect(stockMarketRule(Date.parse("2026-02-05T03:00:00Z"), policy).rule).toBe("closed_weekday");
    // Good Friday 2026: the Thursday close starts the long weekend.
    expect(stockMarketRule(Date.parse("2026-04-02T19:00:00Z"), policy).rule).toBe("park");
  });

  it("parks before the Friday close and re-enters 30 minutes after Monday's open", () => {
    const open = sec("2026-02-06T16:00:00Z");
    const fridayToMonday = (sec("2026-02-09T15:00:00Z") - open) / hour + 1;
    const { steps } = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), open, new Array(fridayToMonday).fill(150));
    const at = (iso: string) => steps[(sec(iso) - open) / hour];
    expect(at("2026-02-06T16:00:00Z").action.kind).toBe("open");
    const park = at("2026-02-06T20:00:00Z");
    expect(park.action.kind).toBe("park_weekend");
    expect(park.receipt?.reason).toMatch(/weekend gap/);
    expect(park.nextState.ledger.swapCostsUsd).toBe(at("2026-02-06T19:00:00Z").nextState.ledger.swapCostsUsd);
    expect(park.nextState.idle).not.toBeNull();
    expect(at("2026-02-08T12:00:00Z").action.kind).toBe("hold");
    expect(at("2026-02-09T14:00:00Z").action.kind).toBe("hold");
    expect(at("2026-02-09T15:00:00Z").action.kind).toBe("reenter_open");
    expect(at("2026-02-09T15:00:00Z").nextState.idle).toBeNull();
  });

  it("widens before a Monday–Thursday close", () => {
    const { steps } = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), sec("2026-02-04T16:00:00Z"),
      new Array(5).fill(150), 60);
    expect(steps[0].action.kind).toBe("open");
    const widen = steps[4];
    expect(widen.action.kind).toBe("widen_pre_close");
    const before = steps[3].nextState.position!;
    const after = widen.nextState.position!;
    expect(after.upperPrice / after.lowerPrice).toBeGreaterThan(before.upperPrice / before.lowerPrice);
    expect(after.widened).toBe(true);
  });

  it("keeps the closed-hours range through the next open instead of a daily widen/narrow round trip", () => {
    const start = sec("2026-02-04T16:00:00Z");
    const hours = (sec("2026-02-05T20:00:00Z") - start) / hour + 1;
    const { steps } = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), start, new Array(hours).fill(150), 60);
    const counts = steps.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.action.kind]: (acc[s.action.kind] ?? 0) + 1 }), {});
    // Wednesday's widen holds through Thursday's open and Thursday's pre-close: no recenter, no second widen.
    expect(counts).toEqual({ open: 1, widen_pre_close: 1, hold: hours - 2 });
    expect(steps[steps.length - 1].nextState.position?.widened).toBe(true);
  });

  it("narrows after the open only when the range is over 2.2× the regular-hours target", () => {
    const at = sec("2026-02-05T16:00:00Z");
    const bars = path(at, new Array(60).fill(150));
    const managed = (lower: number, upper: number): AgentState => {
      const state = createAgentState(NVDAX_USDC.address, 0);
      const position: ManagedPosition = {
        ...openPosition(10_000, 150, lower, upper, 1), lowerBinId: 0, upperBinId: 1, openedAt: at - 20 * hour, widened: true,
      };
      return { ...state, status: "active", position, lastRebalanceAt: at - 20 * hour };
    };
    // ±8% is under 2.2 × the 4% regular target: keep it.
    expect(evaluatePositionStep(managed(138, 162), frame(NVDAX_USDC, bars), policy).action.kind).toBe("hold");
    // ±20% is over it: narrow.
    const narrow = evaluatePositionStep(managed(120, 180), frame(NVDAX_USDC, bars), policy);
    expect(narrow.action.kind).toBe("recenter");
    expect(narrow.receipt?.memo).toMatch(/\|reopen_narrow$/);
    expect(narrow.nextState.position?.widened).toBe(false);
  });

  it("withdraws to idle tokens when the closed-hours premium breaks the limit", () => {
    const t = sec("2026-02-04T16:00:00Z");
    const opened = run(NVDAX_USDC, createAgentState(NVDAX_USDC.address, 10_000), t, [150]).state;
    const night = sec("2026-02-05T03:00:00Z");
    const bars = path(night, [...new Array(40).fill(150), 154.5]);
    const premium = frame(NVDAX_USDC, bars, {
      equity: {
        ticker: "NVDA", ...src("https://query1.finance.yahoo.com/v8/finance/chart/NVDA"),
        lastRegularClose: { ts: sec("2026-02-04T20:30:00Z"), open: 150, high: 150, low: 150, close: 150, session: "regular" },
        latestExtended: null,
      },
    });
    const step = evaluatePositionStep(opened, premium, policy);
    expect(step.action.kind).toBe("exit_danger");
    expect(step.receipt?.reason).toMatch(/\+3\.00% vs NVDA last regular close while the market is closed/);
    expect(step.receipt?.reason).toMatch(/idle tokens/);
    expect(step.nextState.ledger.swapCostsUsd).toBe(opened.ledger.swapCostsUsd);
    const equity = step.receipt?.evidence.find((item) => item.label === "equity_reference");
    expect(equity?.source).toBe("yahoo_finance");
    expect(agentEquityUsd(step.nextState, 154.5, 1)).toBeCloseTo(step.marks.preActionEquityUsd, 6);
  });
});

describe("exit-cost-aware positions", () => {
  const now = sec("2026-12-07T17:00:00Z");
  const healthy = frame(SOL_USDC, path(now, new Array(30).fill(100)));
  const dry = frame(SOL_USDC, path(now + hour, new Array(30).fill(100), 10));
  const aware = { ...policy, droughtExitMode: "exit_cost_aware" as const };
  const open = () => evaluatePositionStep(createAgentState(SOL_USDC.address, 10_000), healthy, policy).nextState;

  it("keeps inventory on a cheap drought exit and does not sell it on repeated drought signals", () => {
    const position = open();
    const step = evaluatePositionStep(position, dry, aware);
    expect(step.action.kind).toBe("exit_danger");
    expect(step.receipt?.reason).toMatch(/idle tokens, no swap \(full exit .* bps vs 100 bps limit\)/);
    expect(step.nextState.idle).not.toBeNull();
    expect(step.nextState.ledger.swapCostsUsd).toBe(position.ledger.swapCostsUsd);
    const later = frame(SOL_USDC, path(now + 2 * hour, new Array(30).fill(100), 10));
    expect(evaluatePositionStep(step.nextState, later, aware).action.kind).toBe("hold");
    expect(evaluatePositionStep(position, dry, policy).nextState.idle).toBeNull();
  });

  it("sells thin-route droughts and directional shocks even while tokens are idle", () => {
    const position = open();
    const thin = evaluatePositionStep(position, { ...dry, poolTvlUsd: 1_000 }, aware);
    expect(thin.receipt?.reason).toMatch(/to USDC.*full exit .* bps vs 100 bps limit/);
    expect(thin.nextState.idle).toBeNull();
    const idle = evaluatePositionStep(position, dry, aware).nextState;
    const shock = frame(SOL_USDC, path(now + 2 * hour, [...new Array(29).fill(100), 70], 10));
    const collapse = evaluatePositionStep(idle, shock, aware);
    expect(collapse.signals.dangers.map(({ kind }) => kind)).toContain("drawdown_illiquid");
    expect(collapse.receipt?.reason).toMatch(/idle tokens to USDC/);
    expect(collapse.nextState.idle).toBeNull();
  });

  it("gates discretionary entry by the full exit cost and uses the approved pool override", () => {
    const state = createAgentState(SOL_USDC.address, 10_000, { x: 50, y: 5000 });
    const thin = { ...healthy, poolTvlUsd: 10_000 };
    expect(evaluatePositionStep(state, thin, policy).action.kind).toBe("open");
    const step = evaluatePositionStep(state, thin, {
      ...policy,
      strategyProfiles: {
        [SOL_USDC.address]: {
          profileId: "thin_route", proposalId: "strict_exit", title: "Strict exit", overrides: {
            enforceExitCapacity: true, maxExitCostBps: 5,
          },
          snapshotSha256: "a".repeat(64), ownerPolicySha256: "c".repeat(64), scorecardSha256: "b".repeat(64), approvedAt: new Date(0).toISOString(),
        },
      },
    });
    expect(step.receipt?.memo).toMatch(/\|exit_capacity$/);
    expect(step.nextState.idle).toEqual(state.idle);
  });
});

describe("composable pool strategies", () => {
  const now = sec("2026-02-04T16:00:00Z");
  const idle = createAgentState(SOL_USDC.address, 0, { x: 50, y: 5000 });
  const basic = { entry: "immediate", range: "centered", recenter: "breakout" } as const;
  const start = evaluatePositionStep(idle, frame(SOL_USDC, path(now, Array(30).fill(100))), policy).nextState;

  it("waits for two rises and ignores missing and zero-volume prints on entry", () => {
    const recovery = { ...policy, blueprint: { ...basic, entry: "recovery" } } as const;
    const check = (bars: PairBar[]) => evaluatePositionStep(idle, frame(SOL_USDC, bars), recovery);
    expect(check(path(now, [100, 99, 100])).receipt?.memo).toMatch(/await_recovery$/);
    expect(check(path(now, [98, 99, 100])).action.kind).toBe("open");
    for (const change of [{ synthetic: true }, { volumeUsd: 0 }, { ts: now }]) {
      const bars = path(now, [98, 99, 100]);
      Object.assign(bars[1], change);
      expect(check(bars).nextState.idle).toEqual(idle.idle);
    }
  });

  it("takes opposite inventory and bin tilts on the same traded move, including Pro tick alignment", () => {
    const bars = path(now, [90, ...Array(24).fill(100)]);
    const market = frame(PRO, bars);
    market.fees.tickSpacing = 10;
    const open = (range: "trend" | "reversion" | "centered") => evaluatePositionStep(
      { ...idle, poolAddress: PRO.address }, market, { ...policy, blueprint: { ...basic, range } },
    ).nextState.position!;
    const trend = open("trend");
    const fade = open("reversion");
    expect(trend.lowerBinId).toBeGreaterThan(fade.lowerBinId);
    expect(trend.upperBinId).toBeGreaterThan(fade.upperBinId);
    expect(trend.x0).toBeGreaterThan(fade.x0);
    expect(trend.lowerBinId / 10).toBe(Math.floor(trend.lowerBinId / 10));
    expect(fade.upperBinId / 10).toBe(Math.floor(fade.upperBinId / 10));
    bars[0].synthetic = true;
    expect(open("trend")).toEqual(open("centered"));
  });

  it("separates a first breakout, same-side confirmation and an anchored band in both modes", () => {
    for (const mode of ["live", "replay"] as const) {
      const step = (recenter: "breakout" | "confirmed" | "anchor", bars: PairBar[]) =>
        evaluatePositionStep(start, frame(SOL_USDC, bars, { mode }), { ...policy, blueprint: { ...basic, recenter } });
      const end = now + 24 * hour;
      const first = path(end, [100, 110]);
      expect(step("breakout", first).action.kind).toBe("recenter");
      expect(step("confirmed", first).receipt?.memo).toMatch(/await_confirmation$/);
      expect(step("confirmed", path(end, [90, 110])).action.kind).toBe("skip_policy");
      const both = path(end, [109, 110]);
      expect(step("confirmed", both).action.kind).toBe("recenter");
      const unknownUpdate = { ...start, lastRebalanceAt: null, position: { ...start.position!, openedAt: end } };
      expect(evaluatePositionStep(unknownUpdate, frame(SOL_USDC, both, { mode }),
        { ...policy, blueprint: { ...basic, recenter: "confirmed" } }).action.kind).toBe("recenter");
      expect(step("anchor", both).nextState.position).toEqual(start.position);
      both[0].synthetic = true;
      expect(step("confirmed", both).action.kind).toBe("skip_policy");
      expect(step("anchor", path(end, Array(24).fill(110), 0)).action.kind).toBe("exit_danger");
    }
  });

  it("keeps stock weekend protection ahead of the anchor and entry rules", () => {
    const friday = sec("2026-02-06T20:00:00Z");
    const step = evaluatePositionStep({ ...start, poolAddress: NVDAX_USDC.address },
      frame(NVDAX_USDC, path(friday, Array(24).fill(110))),
      { ...policy, blueprint: { entry: "recovery", range: "trend", recenter: "anchor" } });
    expect(step.action.kind).toBe("park_weekend");
  });
});

describe("tokenized equity sessions", () => {
  const regular: PolicyConfig = { ...policy, blueprint: {
    equitySession: "regular_only", entry: "immediate", range: "reference", recenter: "confirmed",
  } };
  const post: PolicyConfig = { ...regular, blueprint: { ...regular.blueprint!, equitySession: "confirmed_post" } };
  const initial = createAgentState(NVDAX_USDC.address, 0, { x: 50, y: 5000 });
  function at(iso: string) {
    const ts = sec(iso);
    const f = frame(NVDAX_USDC, path(ts, Array(25).fill(100)));
    f.equity!.lastRegularClose!.ts = ts - hour;
    return f;
  }
  const open = () => evaluatePositionStep(initial, at("2026-02-04T16:00:00Z"), regular).nextState;
  function afterHours() {
    const f = at("2026-02-04T22:00:00Z");
    const bar = f.equity!.lastRegularClose!;
    bar.ts = sec("2026-02-04T20:30:00Z");
    f.equity!.latestExtended = { ...bar, session: "post", ts: f.ts - hour };
    return f;
  }

  it("opens a base-only band, stops on combined portfolio equity and never reopens a stopped position", () => {
    const state = createAgentState(NVDAX_USDC.address, 0, { x: 10, y: 0 });
    state.reserve = { x: 90, y: 0 };
    const risk = { preserve: true, stopUsd: 9200 };
    const entered = evaluatePositionStep(state, at("2026-02-04T16:00:00Z"), regular, risk);
    expect(entered.action.kind).toBe("open");
    expect(entered.nextState.position?.lowerPrice).toBeGreaterThan(100);
    expect(entered.nextState.position?.y0).toBe(0);
    expect(entered.nextState.ledger.swapCostsUsd).toBe(0);
    const stopped = evaluatePositionStep(entered.nextState, at("2026-02-04T17:00:00Z"), regular,
      { ...risk, portfolioUsd: 9199 });
    expect(stopped.action.kind).toBe("close");
    expect(stopped.nextState.reserve?.x).toBe(90);
    expect(stopped.nextState.idle?.x).toBeCloseTo(10);
    const recovered = evaluatePositionStep(stopped.nextState, at("2026-02-05T16:00:00Z"), regular, risk);
    expect(recovered.nextState.status).toBe("blocked");
    expect(recovered.nextState.position).toBeNull();
  });

  it("parks unswapped before a close and requires a settled session with fresh prices for re-entry", () => {
    const parked = evaluatePositionStep(open(), at("2026-02-04T20:00:00Z"), regular);
    expect(parked.action.kind).toBe("park_session");
    expect(parked.nextState.idle!.x).toBeGreaterThan(0);
    expect(parked.nextState.idle!.y).toBeGreaterThan(0);
    expect(evaluatePositionStep(parked.nextState, afterHours(), post).action.kind).toBe("hold");
    const next = at("2026-02-05T16:00:00Z");
    expect(evaluatePositionStep(parked.nextState, next, regular).action.kind).toBe("reenter_open");
    for (const offset of [-2 * hour, -hour / 2]) {
      next.equity!.lastRegularClose!.ts = next.ts + offset;
      expect(evaluatePositionStep(parked.nextState, next, regular).nextState.position).toBeNull();
    }
    next.equity!.lastRegularClose!.ts = next.ts - hour;
    next.bar.synthetic = true;
    expect(evaluatePositionStep(initial, next, post).nextState.position).toBeNull();
  });

  it("allows only existing LP at the close and requires fresh, aligned prints thereafter", () => {
    const close = at("2026-02-04T21:00:00Z");
    close.equity!.lastRegularClose!.ts = close.ts - hour / 2;
    const before = evaluatePositionStep(open(), at("2026-02-04T20:00:00Z"), post);
    const held = evaluatePositionStep(before.nextState, close, post);
    expect(held.nextState.status).toBe("active");
    expect(evaluatePositionStep(initial, afterHours(), post).nextState.position).toBeNull();
    expect(evaluatePositionStep(held.nextState, afterHours(), post).action.kind).toBe("hold");
    const f = afterHours();
    f.equity!.latestExtended!.close = 104;
    expect(evaluatePositionStep(held.nextState, f, post).action.kind).toBe("park_session");
    f.equity!.latestExtended = null;
    expect(evaluatePositionStep(held.nextState, f, post).action.kind).toBe("park_session");
    f.equity!.lastRegularClose!.close = 104;
    expect(evaluatePositionStep(held.nextState, f, post).action.kind).toBe("exit_danger");
  });

  it("respects early closes and weekend protection for both designs", () => {
    for (const p of [regular, post]) {
      expect(evaluatePositionStep(open(), at("2026-02-06T20:00:00Z"), p).action.kind).toBe("park_weekend");
      expect(evaluatePositionStep(open(), at("2026-11-27T17:00:00Z"), p).action.kind).toBe("park_weekend");
    }
  });

  it("converts USD stock prices to SOL per token before shifting and bounding both range edges", () => {
    const ts = sec("2026-02-04T16:00:00Z");
    const f = frame(TRACKED_POOLS[4], path(ts, Array(25).fill(2)).map(b => ({ ...b, quoteUsd: 50, usdClose: 100 })));
    const ref = f.equity!.lastRegularClose!;
    ref.ts = ts - hour;
    ref.close = 102;
    const widths = rangeWidths(f, "reference", 10, 4, 25);
    expect(widths.down).toBeCloseTo(8);
    expect(widths.up).toBeCloseTo(12);
    ref.close = 70;
    expect(rangeWidths(f, "reference", 10, 4, 25)).toEqual({ down: 25, up: 4 });
  });
});
