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
import { createRuntimeStore } from "../src/server/runtime-store";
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
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "stillwatch-policy-"));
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
