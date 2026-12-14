import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentState } from "../engine/agent";
import { DEFAULT_POLICY, STRATEGY_PROFILE_IDS, validatePoolOverrides } from "../engine/policy";
import { POLICY_BOUNDS } from "../lib/policy-bounds";
import { getPoolByAddress } from "../lib/pools";
import type { AgentReceipt, ApprovedStrategyProfile, EvidenceItem, PolicyConfig } from "../lib/types";
import type { UnsignedPayload } from "../solana/rpc";
import { isObject } from "./http";

function canonicalOwnerPolicySha256(policy: PolicyConfig): string {
  const { strategyProfiles: _profiles, ...owner } = policy;
  void _profiles;
  return createHash("sha256").update(JSON.stringify(owner, (_key, entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  })).digest("hex");
}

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

export interface AgentActivity { ts: number; text: string; signature?: string; failed?: boolean }
export interface AgentWalletRecord {
  publicKey: string;
  createdAt: number;
  // funding: transfer sent, not yet confirmed; active: the agent manages it; withdrawing / closed: funds go back to the owner.
  status: "funding" | "active" | "withdrawing" | "closed";
  // Set when the agent exits to tokens, so it waits out the cooldown before reopening.
  exitedAt?: number;
  // When the agent last evaluated this pool.
  checkedAt?: number;
  activity: AgentActivity[];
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

const sha256 = /^[0-9a-f]{64}$/;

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
  if (policy.strategyProfiles) next.strategyProfiles = { ...policy.strategyProfiles };
  let add: string[] = [];
  let remove: string[] = [];
  for (const [key, value] of Object.entries(update)) {
    if (key === "strategyProfiles") {
      throw new RuntimeInputError("Use the strategist apply endpoint to install a verified profile");
    } else if (key === "removeStrategyProfiles") {
      for (const address of poolList(key, value)) delete next.strategyProfiles?.[address];
    } else if (key === "droughtExitMode") {
      if (value !== "sell_to_usdc" && value !== "exit_cost_aware") throw new RuntimeInputError("Invalid droughtExitMode");
      next.droughtExitMode = value;
    } else if (key === "allowTokenizedStocksLive" || key === "enforceExitCapacity") {
      if (typeof value !== "boolean") throw new RuntimeInputError(`${key} must be a boolean`);
      next[key] = value;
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
  if (next.strategyProfiles) {
    const ownerHash = canonicalOwnerPolicySha256(next);
    const active: Record<string, ApprovedStrategyProfile> = {};
    for (const [address, profile] of Object.entries(next.strategyProfiles)) {
      if (profile.ownerPolicySha256 !== ownerHash) continue;
      try {
        active[address] = { ...profile, overrides: validatedOverrides(profile.overrides, next, address) };
      } catch {
        // Invalidate profiles whose bounds are no longer valid under the updated owner policy.
      }
    }
    if (Object.keys(active).length > 0) next.strategyProfiles = active;
    else delete next.strategyProfiles;
  }
  return next;
}

function validatedOverrides(overrides: unknown, policy: PolicyConfig, address: string) {
  try {
    return validatePoolOverrides(overrides, policy, address);
  } catch (error) {
    throw new RuntimeInputError(error instanceof Error ? error.message : "Invalid strategy profile overrides");
  }
}

function readStrategyProfile(address: string, value: unknown, policy: PolicyConfig): ApprovedStrategyProfile {
  if (!getPoolByAddress(address) || !isObject(value)) throw new RuntimeInputError("Invalid stored strategy profile");
  const { profileId, proposalId, title, overrides, snapshotSha256, ownerPolicySha256, scorecardSha256, approvedAt } = value;
  const id = STRATEGY_PROFILE_IDS.find((id) => id === profileId);
  if (!id || typeof proposalId !== "string" || !proposalId || typeof title !== "string" || !title ||
      typeof snapshotSha256 !== "string" || !sha256.test(snapshotSha256) ||
      typeof ownerPolicySha256 !== "string" || !sha256.test(ownerPolicySha256) ||
      typeof scorecardSha256 !== "string" || !sha256.test(scorecardSha256) ||
      typeof approvedAt !== "string" || !Number.isFinite(Date.parse(approvedAt))) {
    throw new RuntimeInputError("Invalid stored strategy approval metadata");
  }
  return { profileId: id, proposalId, title, overrides: validatedOverrides(overrides, policy, address),
    snapshotSha256, ownerPolicySha256, scorecardSha256, approvedAt };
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
  const strategistFile = path.join(root, "strategist.json");
  const lockDir = path.join(root, ".write-lock");
  const portfolioFile = path.join(root, "portfolio.json");
  // Positions a wallet deposited through Ranger: owner -> pool -> position accounts.
  const managedFile = path.join(root, "managed.json");
  // Agent wallets hold no secrets here: keys are derived from AGENT_MASTER_SEED on demand.
  const agentFile = path.join(root, "agent-wallets.json");
  function readAgents(): Record<string, Record<string, AgentWalletRecord>> {
    const raw = readText(agentFile);
    return raw ? JSON.parse(raw) : {};
  }
  function readManaged(): Record<string, Record<string, string[]>> {
    const raw = readText(managedFile);
    return raw ? JSON.parse(raw) : {};
  }
  function readPortfolio(): import("./portfolio").PortfolioRecord | null {
    const raw = readText(portfolioFile);
    return raw ? JSON.parse(raw) : null;
  }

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
    const { strategyProfiles, ...base } = overrides;
    const policy = applyPolicyUpdate(DEFAULT_POLICY, base);
    if (strategyProfiles !== undefined) {
      if (!isObject(strategyProfiles)) throw new RuntimeInputError("Stored strategyProfiles must be an object");
      const ownerHash = canonicalOwnerPolicySha256(policy);
      const validProfiles: Record<string, ApprovedStrategyProfile> = {};
      for (const [address, raw] of Object.entries(strategyProfiles)) {
        try {
          const parsed = readStrategyProfile(address, raw, policy);
          if (parsed.ownerPolicySha256 === ownerHash) validProfiles[address] = parsed;
        } catch {
          // Ignore legacy or stale stored profiles that no longer match the current owner policy.
        }
      }
      if (Object.keys(validProfiles).length > 0) policy.strategyProfiles = validProfiles;
    }
    return policy;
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
    readPortfolio,
    savePortfolio: (previous: ReturnType<typeof readPortfolio>, next: ReturnType<typeof readPortfolio>, policy: PolicyConfig) =>
      writeLocked(() => {
        const current = readPortfolio();
        // A crossed stop wins over a concurrent normal check on the same plan.
        // It cannot resurrect a reset plan, or replace the original trigger time.
        const latch = next?.plan.stoppedAt && current && !current.plan.stoppedAt &&
          current.plan.id === previous?.plan.id && current.plan.id === next.plan.id;
        if ((!latch && current?.revision !== previous?.revision) || JSON.stringify(readPolicy()) !== JSON.stringify(policy)) {
          throw new RuntimeConflictError("Your plan or policy changed. Refresh before continuing.");
        }
        const content = JSON.stringify(next);
        if (Buffer.byteLength(content) > 1_000_000) throw new RuntimeInputError("Portfolio report is too large.");
        atomicWrite(portfolioFile, content);
      }),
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
    readStrategistDossier: (): unknown => {
      const text = readText(strategistFile);
      return text ? JSON.parse(text) : null;
    },
    writeStrategistDossier: (dossier: unknown, signal?: AbortSignal) => writeLocked(() => {
      signal?.throwIfAborted();
      atomicWrite(strategistFile, JSON.stringify(dossier, null, 2) + "\n");
    }),
    updateStrategyProfile: (
      address: string, profile: ApprovedStrategyProfile | null, verifiedOwnerPolicy?: PolicyConfig,
      proposalId?: string, scorecardSha256?: string,
    ): Promise<PolicyConfig> => writeLocked(() => {
      const policy = readPolicy();
      const { strategyProfiles, ...owner } = policy;
      const profiles = { ...strategyProfiles };
      if (profile) {
        if (!verifiedOwnerPolicy || JSON.stringify(owner) !== JSON.stringify(verifiedOwnerPolicy)) {
          throw new RuntimeConflictError("Owner policy changed during verification. Run the strategist again.");
        }
        profiles[address] = readStrategyProfile(address, profile, policy);
      } else {
        if (proposalId && profiles[address]?.proposalId !== proposalId) {
          throw new RuntimeConflictError("The active strategy profile has changed.");
        }
        if (scorecardSha256 && profiles[address]?.scorecardSha256 !== scorecardSha256) {
          throw new RuntimeConflictError("The active strategy profile has changed.");
        }
        delete profiles[address];
      }
      const next = Object.keys(profiles).length ? { ...owner, strategyProfiles: profiles } : owner;
      atomicWrite(policyFile, JSON.stringify(next, null, 2) + "\n");
      return next;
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
    readManaged: (owner: string) => readManaged()[owner] ?? {},
    readAgentWallets: () => readAgents(),
    /** Read-modify-write of one agent record under the store lock; records are never deleted, so a key stays findable. */
    updateAgentWallet: (owner: string, pool: string, update: (current: AgentWalletRecord | undefined) => AgentWalletRecord) =>
      writeLocked(() => {
        const all = readAgents();
        const next = update(all[owner]?.[pool]);
        all[owner] = { ...all[owner], [pool]: next };
        atomicWrite(agentFile, JSON.stringify(all));
        return next;
      }),
    setManaged: (owner: string, pool: string, positions: string[]) => writeLocked(() => {
      const all = readManaged();
      const pools = { ...all[owner] };
      if (positions.length) pools[pool] = positions;
      else delete pools[pool];
      if (Object.keys(pools).length) all[owner] = pools;
      else delete all[owner];
      atomicWrite(managedFile, JSON.stringify(all));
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
