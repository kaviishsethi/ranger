import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentState } from "../engine/agent";
import { DEFAULT_POLICY } from "../engine/policy";
import { POLICY_BOUNDS } from "../lib/policy-bounds";
import { getPoolByAddress } from "../lib/pools";
import type { AgentReceipt, EvidenceItem, PolicyConfig } from "../lib/types";
import type { UnsignedPayload } from "../solana/rpc";
import { isObject } from "./http";

export type ExecutionMode = "propose" | "live";

export interface RuntimeProposal {
  transactions: Array<UnsignedPayload & {
    kind: "meteora" | "jupiter" | "memo";
    signedBase64Tx?: string;
    simulation?: { err: unknown; unitsConsumed?: number };
  }>;
  status: "unsigned" | "incomplete" | "memo_only";
  message?: string;
}

export interface RuntimeReceipt extends AgentReceipt {
  mode: ExecutionMode;
  proposal?: RuntimeProposal;
}

export interface RuntimeMarket {
  ts: number;
  currentPrice: number;
  quoteUsd: number;
  usdClose: number;
  poolTvlUsd?: number;
  liquidityEventsSupported: boolean;
  stockSpreadPct: number | null;
  lastRegularCloseUsd: number | null;
  evidence: EvidenceItem[];
}

export interface RuntimeState {
  revision: string | null;
  receiptEpoch?: string;
  updatedAt: string | null;
  positions: Record<string, AgentState>;
  markets: Record<string, RuntimeMarket>;
  // This batch also acts as an outbox if a process stops before the JSONL rename.
  pendingReceipts: RuntimeReceipt[];
}

const policyBounds = POLICY_BOUNDS;

export class RuntimeInputError extends Error {}
export class RuntimeConflictError extends Error {}
export class LiveExecutionError extends Error {}

type StoredRuntimeReceipt = Omit<RuntimeReceipt, "mode"> & { mode: ExecutionMode | "simulate" };

function normalizeReceipt({ mode, ...receipt }: StoredRuntimeReceipt): RuntimeReceipt {
  return { ...receipt, mode: mode === "simulate" ? "propose" : mode };
}

function poolList(key: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.some((address) => typeof address !== "string" || !getPoolByAddress(address))) {
    throw new RuntimeInputError(`${key} must contain tracked pool addresses`);
  }
  return [...new Set<string>(value)];
}

/**
 * Applies a policy patch (see `PolicyPatch`). A full `allowedPoolAddresses` list applies first; then the per-pool
 * `allowedPoolsAdd` / `allowedPoolsRemove` deltas apply to the result, so a delta always lands on the latest list.
 */
export function applyPolicyUpdate(policy: PolicyConfig, update: unknown): PolicyConfig {
  if (!isObject(update)) throw new RuntimeInputError("Policy must be a JSON object");
  const next = { ...policy, allowedPoolAddresses: [...policy.allowedPoolAddresses] };
  let add: string[] = [];
  let remove: string[] = [];
  for (const [key, value] of Object.entries(update)) {
    if (key === "allowTokenizedStocksLive") {
      if (typeof value !== "boolean") throw new RuntimeInputError("allowTokenizedStocksLive must be a boolean");
      next.allowTokenizedStocksLive = value;
    } else if (key === "allowedPoolAddresses") {
      next.allowedPoolAddresses = poolList(key, value);
    } else if (key === "allowedPoolsAdd") {
      add = poolList(key, value);
    } else if (key === "allowedPoolsRemove") {
      remove = poolList(key, value);
    } else if (Object.hasOwn(policyBounds, key)) {
      const field = key as keyof typeof policyBounds;
      const [min, max, integer] = policyBounds[field];
      if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max ||
          (integer && !Number.isInteger(value))) {
        throw new RuntimeInputError(`${key} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
      }
      next[field] = value;
    } else {
      throw new RuntimeInputError(`Unknown policy field ${key}`);
    }
  }
  if (add.some((address) => remove.includes(address))) {
    throw new RuntimeInputError("allowedPoolsAdd and allowedPoolsRemove must not name the same pool");
  }
  next.allowedPoolAddresses = [
    ...next.allowedPoolAddresses.filter((address) => !remove.includes(address)),
    ...add.filter((address) => !next.allowedPoolAddresses.includes(address)),
  ];
  if (next.minHalfWidthPct > next.maxHalfWidthPct) {
    throw new RuntimeInputError("minHalfWidthPct must be no greater than maxHalfWidthPct");
  }
  return next;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
}

function atomicWrite(file: string, content: string) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function mergeReceipts(...batches: RuntimeReceipt[][]) {
  const deduped = new Map<string, RuntimeReceipt>();
  for (const batch of batches) {
    for (const receipt of batch) deduped.set(`${receipt.mode}:${receipt.id}`, receipt);
  }
  return [...deduped.values()].sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id));
}

function receiptLines(receipts: RuntimeReceipt[], receiptEpoch?: string) {
  const lines: string[] = [];
  let bytes = 0;
  for (const receipt of receipts) {
    const line = JSON.stringify({ ...receipt, receiptEpoch }) + "\n";
    bytes += Buffer.byteLength(line);
    if (bytes > 8 * 1024 * 1024) break;
    lines.push(line);
  }
  return lines.reverse().join("");
}

function reclaimLock(lockDir: string) {
  try {
    const [owner] = fs.readdirSync(lockDir);
    if (!owner) {
      if (Date.now() - fs.statSync(lockDir).mtimeMs > 30_000) fs.rmdirSync(lockDir);
      return;
    }
    const pid = Number(owner.split("-")[0]);
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return;
      // Only the contender that removes this exact ownership file may remove the directory.
      fs.unlinkSync(path.join(lockDir, owner));
      fs.rmdirSync(lockDir);
    }
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

export function createRuntimeStore(root = path.resolve("data/runtime")) {
  const stateFile = path.join(root, "state.json");
  const receiptsFile = path.join(root, "receipts.jsonl");
  const policyFile = path.join(root, "policy.json");
  const lockDir = path.join(root, ".write-lock");

  function readState(): RuntimeState {
    const text = readText(stateFile);
    if (!text) return { revision: null, updatedAt: null, positions: {}, markets: {}, pendingReceipts: [] };
    const state = JSON.parse(text) as Omit<RuntimeState, "pendingReceipts"> & { pendingReceipts?: StoredRuntimeReceipt[] };
    return { ...state, pendingReceipts: (state.pendingReceipts ?? []).map(normalizeReceipt) };
  }

  function readLog(epoch?: string): RuntimeReceipt[] {
    return (readText(receiptsFile) ?? "").split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as StoredRuntimeReceipt & { receiptEpoch?: string })
      .filter(({ receiptEpoch }) => receiptEpoch === epoch)
      .map(({ receiptEpoch, ...receipt }) => {
        void receiptEpoch;
        return normalizeReceipt(receipt);
      });
  }

  function readPolicy(): PolicyConfig {
    const text = readText(policyFile);
    const overrides: unknown = text ? JSON.parse(text) : {};
    if (!isObject(overrides)) throw new RuntimeInputError("Stored policy must be a JSON object");
    return applyPolicyUpdate(DEFAULT_POLICY, overrides);
  }

  async function writeLocked<T>(write: () => T): Promise<T> {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 3000;
    for (;;) {
      try {
        fs.mkdirSync(lockDir, { mode: 0o700 });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        reclaimLock(lockDir);
        if (Date.now() >= deadline) throw new RuntimeConflictError("Runtime storage is busy");
        await delay(30);
      }
    }
    const identity = path.join(lockDir, `${process.pid}-${randomUUID()}`);
    try {
      fs.writeFileSync(identity, "", { flag: "wx" });
      return write();
    } finally {
      fs.rmSync(identity, { force: true });
      fs.rmdirSync(lockDir);
    }
  }

  return {
    readState,
    readPolicy,
    readReceipts: () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const state = readState();
        const receipts = readLog(state.receiptEpoch);
        if (state.revision === readState().revision) return mergeReceipts(receipts, state.pendingReceipts);
      }
      throw new RuntimeConflictError("Runtime storage changed while reading receipts.");
    },
    updatePolicy: (update: unknown) => writeLocked(() => {
      const policy = applyPolicyUpdate(readPolicy(), update);
      atomicWrite(policyFile, JSON.stringify(policy, null, 2) + "\n");
      return policy;
    }),
    commitCycle: (previous: RuntimeState, policy: PolicyConfig, patch: {
      updatedAt: string;
      positions: RuntimeState["positions"];
      markets: RuntimeState["markets"];
      receipts: RuntimeReceipt[];
    }) => writeLocked(() => {
      const current = readState();
      if (current.revision !== previous.revision || JSON.stringify(readPolicy()) !== JSON.stringify(policy)) {
        throw new RuntimeConflictError("Runtime state or policy changed during this cycle. Run the cycle again.");
      }
      const receipts = mergeReceipts(readLog(current.receiptEpoch), current.pendingReceipts, patch.receipts);
      const state: RuntimeState = {
        revision: randomUUID(),
        receiptEpoch: current.receiptEpoch,
        updatedAt: patch.updatedAt,
        positions: { ...current.positions, ...patch.positions },
        markets: { ...current.markets, ...patch.markets },
        pendingReceipts: patch.receipts,
      };
      atomicWrite(stateFile, JSON.stringify(state) + "\n");
      atomicWrite(receiptsFile, receiptLines(receipts, state.receiptEpoch));
      if (patch.receipts.length) atomicWrite(stateFile, JSON.stringify({ ...state, pendingReceipts: [] }) + "\n");
    }),
    resetRuntime: () => writeLocked(() => {
      atomicWrite(stateFile, JSON.stringify({
        revision: randomUUID(), receiptEpoch: randomUUID(), updatedAt: null, positions: {}, markets: {}, pendingReceipts: [],
      }) + "\n");
      atomicWrite(receiptsFile, "");
    }),
  };
}

export const runtimeStore = createRuntimeStore();
