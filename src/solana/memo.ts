import { createHash } from "node:crypto";
import { PublicKey, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import { memoPreview } from "../engine/agent";
import { BRAND } from "../lib/brand";
import type { AgentActionKind, AgentReceipt } from "../lib/types";
import { SPL_MEMO_PROGRAM_ID } from "./constants";
import { fetchParsedTransaction, unsignedPayload } from "./rpc";

const memoProgram = new PublicKey(SPL_MEMO_PROGRAM_ID);
const actionKinds = new Set<string>([
  "open", "hold", "recenter", "widen_pre_close", "park_weekend", "park_session", "reenter_open", "exit_danger", "skip_policy", "close",
]);
const rangeActions = new Set(["open", "recenter", "widen_pre_close", "reenter_open"]);
const maxMemoBytes = 200;

export interface ParsedReceiptMemo {
  version: "v1";
  poolPrefix: string;
  action: AgentActionKind;
  ts: number;
  range: { lowerBinId: number; upperBinId: number } | null;
  code: string;
  sha8: string | null;
}

export function parseReceiptMemo(raw: string): ParsedReceiptMemo {
  if (Buffer.byteLength(raw, "utf8") > maxMemoBytes) throw new Error("Receipt memo exceeds 200 UTF-8 bytes");
  const fields = raw.split("|");
  const [prefix, version, poolPrefix, action, timestamp, rangeField, code, sha8] = fields;
  const ts = Number(timestamp);
  if ((fields.length !== 7 && fields.length !== 8) || prefix !== BRAND.memoPrefix || version !== "v1" ||
      !/^[1-9A-HJ-NP-Za-km-z]{8}$/.test(poolPrefix) || !actionKinds.has(action) ||
      !/^\d+$/.test(timestamp) || !Number.isSafeInteger(ts) || !/^[a-z0-9_]+$/.test(code) ||
      (sha8 !== undefined && !/^[a-f0-9]{8}$/.test(sha8))) {
    throw new Error("Invalid Ranger receipt memo");
  }
  let range: ParsedReceiptMemo["range"] = null;
  if (rangeActions.has(action)) {
    const match = /^(-?\d+):(-?\d+)$/.exec(rangeField);
    if (!match) throw new Error("Invalid receipt bin range");
    const lowerBinId = Number(match[1]);
    const upperBinId = Number(match[2]);
    if (!Number.isSafeInteger(lowerBinId) || !Number.isSafeInteger(upperBinId) || lowerBinId >= upperBinId) {
      throw new Error("Invalid receipt bin range");
    }
    range = { lowerBinId, upperBinId };
  } else if (rangeField !== "-") {
    throw new Error("Unexpected receipt bin range");
  }
  return { version, poolPrefix, action: action as AgentActionKind, ts, range, code, sha8: sha8 ?? null };
}

export function encodeReceiptMemo(receipt: AgentReceipt): string {
  const { code } = parseReceiptMemo(receipt.memo);
  const preview = memoPreview(receipt.poolAddress, receipt.ts, receipt.action, code);
  const sha8 = createHash("sha256").update(JSON.stringify([
    receipt.id, receipt.poolAddress, receipt.ts, receipt.action, receipt.reason, receipt.evidence, receipt.equityUsd,
  ])).digest("hex").slice(0, 8);
  const memo = `${preview}|${sha8}`;
  parseReceiptMemo(memo);
  return memo;
}

export function buildMemoInstruction(memoText: string, signer?: PublicKey) {
  const data = Buffer.from(memoText, "utf8");
  if (data.length > maxMemoBytes) throw new Error("Receipt memo exceeds 200 UTF-8 bytes");
  return new TransactionInstruction({
    programId: memoProgram,
    keys: signer ? [{ pubkey: signer, isSigner: true, isWritable: false }] : [],
    data,
  });
}

export function buildUnsignedMemoTransaction(memoText: string, payer: PublicKey, recentBlockhash: string) {
  const transaction = new Transaction({ feePayer: payer, recentBlockhash }).add(buildMemoInstruction(memoText, payer));
  return unsignedPayload(transaction, "Publish the Ranger receipt as an SPL Memo");
}

export async function verifyOnchainMemoSignature(signature: string, connection?: Connection) {
  const transaction = await fetchParsedTransaction(signature, connection);
  if (!transaction?.meta || transaction.meta.err) {
    return { signature, found: !!transaction, slot: transaction?.slot ?? null, memos: [] as string[] };
  }
  const instructions = [
    ...transaction.transaction.message.instructions,
    ...(transaction.meta.innerInstructions ?? []).flatMap(({ instructions }) => instructions),
  ];
  const memos = instructions.flatMap((instruction) =>
    instruction.programId.equals(memoProgram) && "parsed" in instruction && typeof instruction.parsed === "string"
      ? [instruction.parsed]
      : [],
  );
  return { signature, found: true, slot: transaction.slot, memos };
}
