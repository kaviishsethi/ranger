import { Keypair, PublicKey, Transaction, type Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { memoPreview } from "../src/engine/agent";
import { TRACKED_POOLS } from "../src/lib/pools";
import type { RuntimeReceipt } from "../src/server/runtime-store";
import { SPL_MEMO_PROGRAM_ID } from "../src/solana/constants";
import { buildMemoInstruction, buildUnsignedMemoTransaction, encodeReceiptMemo, parseReceiptMemo, verifyOnchainMemoSignature } from "../src/solana/memo";

const pool = TRACKED_POOLS[0];
const receipt: RuntimeReceipt = {
  id: "open-receipt",
  poolAddress: pool.address,
  ts: 1_796_929_200,
  action: { kind: "open", lowerBinId: -30000, upperBinId: -25500, lowerPrice: 49, upperPrice: 78, capitalUsd: 10000 },
  reason: "Opened the position.",
  evidence: [],
  memo: "",
  equityUsd: 10000,
  mode: "propose",
};
receipt.memo = memoPreview(receipt.poolAddress, receipt.ts, receipt.action, "open");

describe("SPL Memo receipts", () => {
  it("round-trips a compact receipt and still reads legacy replay previews", () => {
    const encoded = encodeReceiptMemo(receipt);
    expect(encoded).toMatch(/^ranger\|v1\|HTvjzsfX\|open\|1796929200\|-30000:-25500\|open\|[a-f0-9]{8}$/);
    expect(Buffer.byteLength(encoded, "utf8")).toBeLessThanOrEqual(200);
    expect(parseReceiptMemo(encoded)).toEqual({
      version: "v1", poolPrefix: "HTvjzsfX", action: "open", ts: receipt.ts,
      range: { lowerBinId: -30000, upperBinId: -25500 }, code: "open", sha8: encoded.slice(-8),
    });
    expect(parseReceiptMemo(receipt.memo).sha8).toBeNull();
    const liveReceipt: RuntimeReceipt = { ...receipt, mode: "live" };
    expect(encodeReceiptMemo(liveReceipt)).toBe(encoded);
    expect(encodeReceiptMemo({ ...receipt, reason: "Updated evidence." })).not.toBe(encoded);
  });

  it("checks UTF-8 bytes and rejects mismatched action ranges", () => {
    expect(buildMemoInstruction("é".repeat(100)).data.length).toBe(200);
    expect(() => buildMemoInstruction("é".repeat(101))).toThrow("200 UTF-8 bytes");
    expect(() => parseReceiptMemo(receipt.memo.replace("open|1796929200", "exit_danger|1796929200"))).toThrow("range");
  });

  it("creates the official Memo instruction and serializes a transaction without signatures", () => {
    const payer = Keypair.generate().publicKey;
    const recentBlockhash = Keypair.generate().publicKey.toBase58();
    const memo = encodeReceiptMemo(receipt);
    const instruction = buildMemoInstruction(memo, payer);
    expect(instruction.programId.toBase58()).toBe(SPL_MEMO_PROGRAM_ID);
    expect(instruction.data.toString("utf8")).toBe(memo);
    expect(instruction.keys).toEqual([{ pubkey: payer, isSigner: true, isWritable: false }]);
    const payload = buildUnsignedMemoTransaction(memo, payer, recentBlockhash);
    const transaction = Transaction.from(Buffer.from(payload.base64Tx, "base64"));
    expect(payload.instructionsCount).toBe(1);
    expect(transaction.feePayer?.equals(payer)).toBe(true);
    expect(transaction.signatures.map(({ signature }) => signature)).toEqual([null]);
    expect(transaction.instructions[0].programId.equals(instruction.programId)).toBe(true);
  });
  it("reads parsed memos from successful v1 transactions and ignores failed transactions", async () => {
    const memo = encodeReceiptMemo(receipt);
    const programId = new PublicKey(SPL_MEMO_PROGRAM_ID);
    const tx = {
      slot: 20,
      transaction: { message: { instructions: [{ programId, parsed: memo }] } },
      meta: { err: null, innerInstructions: [{ instructions: [{ programId, parsed: "another memo" }] }] },
    };
    const getParsedTransaction = vi.fn().mockResolvedValueOnce(tx)
      .mockResolvedValueOnce({ ...tx, meta: { err: "failed" } });
    const connection = { getParsedTransaction } as unknown as Connection;
    const signature = "example-signature";
    await expect(verifyOnchainMemoSignature(signature, connection)).resolves.toMatchObject({
      found: true, slot: 20, memos: [memo, "another memo"],
    });
    expect(getParsedTransaction).toHaveBeenCalledWith(signature, {
      commitment: "confirmed", maxSupportedTransactionVersion: 1,
    });
    await expect(verifyOnchainMemoSignature(signature, connection)).resolves.toMatchObject({ memos: [] });
  });

});
