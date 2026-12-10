import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Keypair, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentState, memoPreview } from "../src/engine/agent";
import { DEFAULT_POLICY, validateLiveEligibility } from "../src/engine/policy";
import { TRACKED_POOLS } from "../src/lib/pools";
import type { AgentReceipt, MarketFrame, PolicyConfig } from "../src/lib/types";
import { buildUnsignedProposal } from "../src/server/agent-proposal";
import { validateExecutionMode } from "../src/server/agent-runner";
import { createRuntimeStore } from "../src/server/runtime-store";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, JUPITER_ROUTER_PROGRAM_ID, JUPITER_V6_PROGRAM_ID,
  METEORA_DLMM_PRO_PROGRAM_ID, METEORA_DLMM_PROGRAM_ID, SPL_MEMO_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "../src/solana/constants";
import { buildPrivySolanaPolicy, signSolanaTxWithPrivy } from "../src/solana/privy";

const policy = { ...DEFAULT_POLICY };
const cryptoPool = TRACKED_POOLS[0];
const stockPool = TRACKED_POOLS.find((pool) => pool.assetClass === "tokenized_stock")!;
const malicious = { ...policy, allowTokenizedStocksLive: true } as unknown as PolicyConfig;

afterEach(() => vi.unstubAllEnvs());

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

  it("rejects policy updates that try to enable stocks and overrides edited JSON on reads and writes", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "stillwatch-policy-"));
    try {
      const store = createRuntimeStore(directory);
      const file = path.join(directory, "policy.json");
      await fs.writeFile(file, JSON.stringify({ allowTokenizedStocksLive: true }));
      expect(store.readPolicy().allowTokenizedStocksLive).toBe(false);
      await expect(store.updatePolicy({ allowTokenizedStocksLive: true })).rejects.toThrow("must be false");
      await expect(store.updatePolicy({ maxCapitalPerPoolUsd: -1 })).rejects.toThrow("between");
      const updated = await store.updatePolicy({ maxCapitalPerPoolUsd: 8000 });
      expect(updated).toMatchObject({ maxCapitalPerPoolUsd: 8000, allowTokenizedStocksLive: false });
      expect(JSON.parse(await fs.readFile(file, "utf8")).allowTokenizedStocksLive).toBe(false);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("blocks every tracked tokenized stock in live mode before accessing signers or market data", async () => {
    vi.stubEnv("LIVE_TRADING_ENABLED", "true");
    for (const pool of TRACKED_POOLS.filter(({ assetClass }) => assetClass === "tokenized_stock")) {
      expect(validateLiveEligibility(pool, "live", malicious).allowed).toBe(false);
      expect(() => validateExecutionMode("live", [pool], malicious)).toThrow("Live trading of tokenized stocks is locked");
    }
    await expect(signSolanaTxWithPrivy("unused", "invalid", stockPool.address, malicious)).rejects.toThrow("tokenized stocks is locked");
    vi.stubEnv("LIVE_TRADING_ENABLED", "false");
    expect(() => validateExecutionMode("live", [cryptoPool], policy)).toThrow("LIVE_TRADING_ENABLED=true");
    await expect(signSolanaTxWithPrivy("unused", "invalid", cryptoPool.address, policy)).rejects.toThrow("LIVE_TRADING_ENABLED=true");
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
