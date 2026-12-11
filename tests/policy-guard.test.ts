import { validatePoolOverrides } from "../src/engine/policy";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentState, memoPreview } from "../src/engine/agent";
import { openPosition } from "../src/engine/lp-math";
import { DEFAULT_POLICY, validateLiveEligibility } from "../src/engine/policy";
import { TRACKED_POOLS } from "../src/lib/pools";
import type { AgentReceipt, MarketFrame } from "../src/lib/types";
import { buildUnsignedProposal } from "../src/server/agent-proposal";
import { validateExecutionMode } from "../src/server/agent-runner";
import { createRuntimeStore, type RuntimeReceipt } from "../src/server/runtime-store";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, JUPITER_ROUTER_PROGRAM_ID, JUPITER_V6_PROGRAM_ID,
  METEORA_DLMM_PRO_PROGRAM_ID, METEORA_DLMM_PROGRAM_ID, SPL_MEMO_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "../src/solana/constants";
import * as jupiter from "../src/solana/jupiter";
import * as meteora from "../src/solana/meteora-dlmm";
import { buildPrivySolanaPolicy, signSolanaTxWithPrivy } from "../src/solana/privy";
import { unsignedPayload } from "../src/solana/rpc";

const policy = { ...DEFAULT_POLICY };
const cryptoPool = TRACKED_POOLS[0];
const stockPool = TRACKED_POOLS.find((pool) => pool.name === "NVDAx / USDC")!;
const stockDisabled = { ...policy, allowTokenizedStocksLive: false };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("execution policy", () => {
  it("allows only the configured programs and restricts native SOL transfers to the owner's wrap account", () => {
    const owner = Keypair.generate().publicKey;
    const definition = buildPrivySolanaPolicy(owner);
    const programIds = definition.rules.flatMap(({ conditions }) => conditions.flatMap((condition) =>
      condition.field_source === "solana_program_instruction" ? condition.value : [],
    ));
    expect(new Set(programIds)).toEqual(new Set([
      METEORA_DLMM_PROGRAM_ID, METEORA_DLMM_PRO_PROGRAM_ID, JUPITER_V6_PROGRAM_ID, JUPITER_ROUTER_PROGRAM_ID,
      SPL_MEMO_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
    ]));
    expect(programIds).not.toContain(SystemProgram.programId.toBase58());
    expect(programIds).not.toContain(Keypair.generate().publicKey.toBase58());
    const wrap = definition.rules.find(({ name }) => name.startsWith("Fund"));
    expect(wrap?.conditions).toMatchObject([
      { field: "Transfer.from", value: owner.toBase58() }, { field: "Transfer.to" },
    ]);
    expect(definition.rules.every(({ method, conditions }) => method === "signTransaction" && conditions.length > 0)).toBe(true);
  });

  it("defaults stock eligibility on and persists boolean policy updates", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-policy-"));
    try {
      const store = createRuntimeStore(directory);
      const file = path.join(directory, "policy.json");
      expect(store.readPolicy().allowTokenizedStocksLive).toBe(true);
      await fs.writeFile(file, JSON.stringify({ allowTokenizedStocksLive: false }));
      expect(store.readPolicy().allowTokenizedStocksLive).toBe(false);
      await expect(store.updatePolicy({ allowTokenizedStocksLive: "true" })).rejects.toThrow("must be a boolean");
      await expect(store.updatePolicy({ maxCapitalPerPoolUsd: -1 })).rejects.toThrow("between");
      const updated = await store.updatePolicy({ maxCapitalPerPoolUsd: 8000 });
      expect(updated).toMatchObject({ maxCapitalPerPoolUsd: 8000, allowTokenizedStocksLive: false });
      await store.updatePolicy({ allowTokenizedStocksLive: true });
      expect(store.readPolicy()).toMatchObject({ maxCapitalPerPoolUsd: 8000, allowTokenizedStocksLive: true });
      await store.updatePolicy({ allowTokenizedStocksLive: false });
      expect(JSON.parse(await fs.readFile(file, "utf8")).allowTokenizedStocksLive).toBe(false);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("applies concurrent per-pool allowlist toggles against the latest stored list", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-policy-"));
    try {
      const store = createRuntimeStore(directory);
      const [poolA, poolB, poolC] = TRACKED_POOLS.map(({ address }) => address);
      const everyPool = TRACKED_POOLS.map(({ address }) => address);
      expect(store.readPolicy().allowedPoolAddresses).toEqual(expect.arrayContaining(everyPool));
      // Two operators read the same list, then each turns off a different pool. Neither save may undo the other.
      await Promise.all([
        store.updatePolicy({ allowedPoolsRemove: [poolA] }),
        store.updatePolicy({ allowedPoolsRemove: [poolB] }),
      ]);
      let allowed = store.readPolicy().allowedPoolAddresses;
      expect(allowed).not.toContain(poolA);
      expect(allowed).not.toContain(poolB);
      expect(allowed).toHaveLength(everyPool.length - 2);
      // Re-enabling A while another operator turns off C keeps B off and lands both changes.
      await Promise.all([
        store.updatePolicy({ allowedPoolsAdd: [poolA] }),
        store.updatePolicy({ allowedPoolsRemove: [poolC], maxCapitalPerPoolUsd: 9000 }),
      ]);
      allowed = store.readPolicy().allowedPoolAddresses;
      expect(allowed).toContain(poolA);
      expect(allowed).not.toContain(poolB);
      expect(allowed).not.toContain(poolC);
      expect(store.readPolicy().maxCapitalPerPoolUsd).toBe(9000);
      // Adding an allowed pool or removing a disallowed one is a no-op, never a duplicate.
      await store.updatePolicy({ allowedPoolsAdd: [poolA], allowedPoolsRemove: [poolB] });
      expect(store.readPolicy().allowedPoolAddresses.filter((a) => a === poolA)).toHaveLength(1);
      // The full list stays backward compatible, and deltas apply on top of it.
      expect((await store.updatePolicy({ allowedPoolAddresses: [poolA, poolB] })).allowedPoolAddresses).toEqual([poolA, poolB]);
      expect((await store.updatePolicy({ allowedPoolAddresses: [poolA], allowedPoolsAdd: [poolC] })).allowedPoolAddresses).toEqual([poolA, poolC]);
      await expect(store.updatePolicy({ allowedPoolsAdd: ["not-a-pool"] })).rejects.toThrow("allowedPoolsAdd must contain tracked pool addresses");
      await expect(store.updatePolicy({ allowedPoolsAdd: [poolB], allowedPoolsRemove: [poolB] })).rejects.toThrow("must not name the same pool");
      expect(store.readPolicy().allowedPoolAddresses).toEqual([poolA, poolC]);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("applies the owner's stock restriction and the live trading switch before accessing the signer", async () => {
    vi.stubEnv("LIVE_TRADING_ENABLED", "true");
    for (const pool of TRACKED_POOLS.filter(({ assetClass }) => assetClass === "tokenized_stock")) {
      expect(validateLiveEligibility(pool, "live", policy).allowed).toBe(true);
      expect(() => validateExecutionMode("live", [pool], stockDisabled)).toThrow("allowTokenizedStocksLive=false");
    }
    await expect(signSolanaTxWithPrivy("unused", "invalid", stockPool.address, stockDisabled)).rejects.toThrow("allowTokenizedStocksLive=false");
    vi.stubEnv("LIVE_TRADING_ENABLED", "false");
    for (const pool of [cryptoPool, stockPool]) {
      expect(() => validateExecutionMode("live", [pool], policy)).toThrow("LIVE_TRADING_ENABLED=true");
      await expect(signSolanaTxWithPrivy("unused", "invalid", pool.address, policy)).rejects.toThrow("LIVE_TRADING_ENABLED=true");
    }
  });

  it("normalizes simulation receipts in both the legacy log and the pending outbox", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-receipts-"));
    try {
      const store = createRuntimeStore(directory);
      const legacy = {
        id: "legacy", ts: 1_796_929_200, poolAddress: cryptoPool.address, action: { kind: "skip_policy" },
        reason: "Held by policy.", evidence: [], memo: "", equityUsd: 10_000, mode: "simulate",
      } as const;
      const pending = { ...legacy, id: "pending" };
      await fs.writeFile(path.join(directory, "receipts.jsonl"), JSON.stringify(legacy) + "\n");
      await fs.writeFile(path.join(directory, "state.json"), JSON.stringify({ ...store.readState(), pendingReceipts: [pending] }));
      expect(store.readState().pendingReceipts[0]).toMatchObject({ mode: "propose" });
      expect(store.readReceipts()).toMatchObject([{ id: "legacy", mode: "propose" }, { id: "pending", mode: "propose" }]);

      const replayed: RuntimeReceipt = { ...store.readReceipts()[0], reason: "Updated proposal." };
      await store.commitCycle(store.readState(), store.readPolicy(), {
        positions: {}, markets: {}, receipts: [replayed], updatedAt: new Date().toISOString(),
      });
      expect(store.readReceipts()).toMatchObject([replayed, { id: "pending", mode: "propose" }]);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("proposes unsigned Jupiter, Meteora, and memo transactions for stocks enabled by policy", async () => {
    vi.stubEnv("LIVE_TRADING_ENABLED", "false");
    const owner = Keypair.generate().publicKey;
    const positionSigner = Keypair.generate().publicKey;
    const blockhash = Keypair.generate().publicKey.toBase58();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash }),
      sendRawTransaction: vi.fn(),
    };
    const transaction = (programId: string) => new Transaction({ feePayer: owner, recentBlockhash: blockhash })
      .add(new TransactionInstruction({ programId: new PublicKey(programId), keys: [] }));
    const quote = vi.spyOn(jupiter, "fetchJupiterQuote").mockResolvedValue({
      quote: { otherAmountThreshold: "5000000000" }, estimatedCostBps: 25, withinPolicy: true,
      swapBase64Tx: unsignedPayload(transaction(JUPITER_V6_PROGRAM_ID), "Swap").base64Tx, endpoint: "", fetchedAt: "",
    });
    const open = vi.spyOn(meteora, "buildUnsignedDlmmOpenTx").mockResolvedValue({
      ...unsignedPayload(transaction(METEORA_DLMM_PROGRAM_ID), "Open position"),
      additionalTransactions: [], positionAddresses: [positionSigner.toBase58()],
    });
    const action = { kind: "open", lowerBinId: 1, upperBinId: 2, lowerPrice: 96, upperPrice: 104, capitalUsd: 10_000 } as const;
    const ts = 1_796_929_200;
    const receipt: AgentReceipt = {
      id: "stock-open", ts, poolAddress: stockPool.address, action, equityUsd: 10_000, evidence: [], reason: "Open position.",
      memo: memoPreview(stockPool.address, ts, action, "open"),
    };
    const before = createAgentState(stockPool.address, 10_000);
    const after = {
      ...before, cashUsd: 0,
      position: { ...openPosition(10_000, 100, 96, 104, 1), lowerBinId: 1, upperBinId: 2, openedAt: ts, widened: false },
    };
    const proposal = {
      frame: { pool: stockPool, bar: { close: 100 } } as MarketFrame, receipt, before, after,
      context: { owner, positionSigners: [positionSigner], managedPositions: [], simulate: false },
    };
    const rpc = connection as unknown as Connection;

    const enabled = await buildUnsignedProposal({ ...proposal, policy }, rpc);
    expect(enabled.status).toBe("unsigned");
    expect(enabled.transactions.map(({ kind }) => kind)).toEqual(["jupiter", "meteora", "memo"]);
    expect(enabled.transactions.map(({ base64Tx }) => {
      const tx = Transaction.from(Buffer.from(base64Tx, "base64"));
      expect(tx.signatures.every(({ signature }) => signature === null)).toBe(true);
      return tx.instructions[0].programId.toBase58();
    })).toEqual([JUPITER_V6_PROGRAM_ID, METEORA_DLMM_PROGRAM_ID, SPL_MEMO_PROGRAM_ID]);
    expect(quote).toHaveBeenCalledWith(expect.objectContaining({ inputMint: stockPool.tokenY.address, outputMint: stockPool.tokenX.address }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ poolAddress: stockPool.address, positionSigners: [positionSigner] }), rpc);

    const disabled = await buildUnsignedProposal({ ...proposal, policy: stockDisabled }, rpc);
    expect(disabled.status).toBe("memo_only");
    expect(disabled.transactions).toEqual(enabled.transactions.slice(-1));
    expect(quote).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(connection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("produces an unsigned memo proposal without signing or broadcasting", async () => {
    const owner = Keypair.generate().publicKey;
    const blockhash = Keypair.generate().publicKey.toBase58();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash }),
      simulateTransaction: vi.fn(),
      sendRawTransaction: vi.fn(),
    };
    const receipt: AgentReceipt = {
      id: "policy-skip", ts: 1_796_929_200, poolAddress: cryptoPool.address, action: { kind: "skip_policy" },
      memo: "", evidence: [], equityUsd: 10_000, reason: "Swap cost exceeds policy.",
    };
    receipt.memo = memoPreview(receipt.poolAddress, receipt.ts, receipt.action, "swap_cost");
    const state = createAgentState(cryptoPool.address, 10_000);
    const result = await buildUnsignedProposal({
      frame: { pool: cryptoPool, bar: { close: 59 } } as MarketFrame, receipt, before: state, after: state, policy,
      context: { owner, positionSigners: [], managedPositions: [], simulate: false },
    }, connection as unknown as Connection);
    expect(result.status).toBe("memo_only");
    expect(result.transactions).toHaveLength(1);
    const tx = Transaction.from(Buffer.from(result.transactions[0].base64Tx, "base64"));
    expect(tx.signatures.every(({ signature }) => signature === null)).toBe(true);
    expect(tx.instructions[0].programId.toBase58()).toBe(SPL_MEMO_PROGRAM_ID);
    expect(connection.sendRawTransaction).not.toHaveBeenCalled();
    expect(connection.simulateTransaction).not.toHaveBeenCalled();
  });
});

describe("per-pool strategy overrides", () => {
  it("rejects loosened owner limits and crossed range bounds", () => {
    for (const overrides of [
      { blueprint: null }, { blueprint: { range: "trend" } },
      { blueprint: { entry: "immediate", range: "trend", recenter: "anchor", transaction: "bad" } },
      { blueprint: { entry: "immediate", range: "trend", recenter: "ignore_exits" } },
      { maxCapitalPerPoolUsd: 10_001 }, { maxSwapCostBps: 51 }, { minRebalanceIntervalSec: 43_199 },
      { maxClosedSpreadPct: 2.6 }, { minDailyVolumeUsd: 499 }, { maxExitCostBps: 101 },
      { minHalfWidthPct: 26 }, { maxExitCostBps: 1_001 }, { droughtExitMode: "sell" },
      { allowTokenizedStocksLive: true }, { enforceExitCapacity: "true" },
    ]) expect(() => validatePoolOverrides(overrides, DEFAULT_POLICY)).toThrow();
    expect(() => validatePoolOverrides({ enforceExitCapacity: false }, { ...DEFAULT_POLICY, enforceExitCapacity: true })).toThrow();
    expect(validatePoolOverrides({ maxCapitalPerPoolUsd: 5000, maxExitCostBps: 0, maxClosedSpreadPct: 1.5, minDailyVolumeUsd: 600 }, DEFAULT_POLICY))
      .toEqual({ maxCapitalPerPoolUsd: 5000, maxExitCostBps: 0, maxClosedSpreadPct: 1.5, minDailyVolumeUsd: 600 });
  });
});

it("keeps legacy owner policies readable, validates enforceExitCapacity, and rejects direct profile installation", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ranger-policy-profiles-"));
  try {
    await fs.writeFile(path.join(root, "policy.json"), '{"maxCapitalPerPoolUsd":2000}\n');
    const store = createRuntimeStore(root);
    expect(store.readPolicy()).toEqual({ ...DEFAULT_POLICY, maxCapitalPerPoolUsd: 2000 });
    await expect(store.updatePolicy({ blueprint: { entry: "immediate", range: "trend", recenter: "anchor" } }))
      .rejects.toThrow(/Unknown policy field/);
    await expect(store.updatePolicy({ strategyProfiles: { [cryptoPool.address]: {} } })).rejects.toThrow(/verified profile/);
    await expect(store.updatePolicy({ maxExitCostBps: 1001 })).rejects.toThrow(/maxExitCostBps/);
    await expect(store.updatePolicy({ enforceExitCapacity: "yes" })).rejects.toThrow(/enforceExitCapacity must be a boolean/);
    expect(await store.updatePolicy({ removeStrategyProfiles: [cryptoPool.address] })).toEqual(store.readPolicy());
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
