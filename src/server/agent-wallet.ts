import { createHmac, createPublicKey, verify } from "node:crypto";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction,
  createTransferCheckedInstruction, getAssociatedTokenAddressSync, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair, LAMPORTS_PER_SOL, PublicKey, SystemInstruction, SystemProgram, TransactionInstruction, TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { createAgentState } from "../engine/agent";
import { positionValueUsd, valueUsd } from "../engine/lp-math";
import { withdrawMessage } from "../lib/agent-message";
import { buildUnsignedDlmmCloseTx, fetchDlmmOwnerPositions } from "../solana/meteora-dlmm";
import { createSolanaConnection } from "../solana/rpc";
import { markOnchainPosition } from "./agent-runner";
import { logError } from "./api";
import {
  managedPool, prepareDeposit, propose, publicKey, readMarket, sendInOrder, uncapped, type ManagedStatus,
} from "./managed";
import { RuntimeInputError, runtimeStore, type AgentActivity, type AgentWalletRecord } from "./runtime-store";

/**
 * Agent wallets: one Solana wallet per (owner, pool), funded by a single Phantom transfer and run by Ranger around the clock.
 * Keys are derived from AGENT_MASTER_SEED, so nothing secret is stored on disk and the seed alone recovers every wallet.
 * Funds can only leave an agent wallet into Meteora and Jupiter moves, or back to the owner that funded it.
 */

const SOL = NATIVE_MINT.toBase58();
// Token accounts, the wrapped SOL account and transaction fees for the agent's own moves.
const GAS_SOL = 0.03;
const BASE_FEE_LAMPORTS = 5000;
const SIGNATURE_WINDOW_SEC = 300;
const LOOP_MS = 5 * 60_000;
type Connection = ReturnType<typeof createSolanaConnection>;

export function agentWalletsEnabled() {
  return !!process.env.AGENT_MASTER_SEED?.trim();
}

export function agentKeypair(owner: string, pool: string): Keypair {
  const raw = process.env.AGENT_MASTER_SEED?.trim();
  if (!raw) throw new RuntimeInputError("Agent wallets are not configured on this server.");
  const seed = Buffer.from(raw, "base64");
  if (seed.length !== 32) throw new Error("AGENT_MASTER_SEED must be 32 bytes, base64-encoded.");
  return Keypair.fromSeed(createHmac("sha256", seed).update(`ranger-agent-v1:${owner}:${pool}`).digest());
}

export function verifyOwnerSignature(owner: PublicKey, message: string, signature: Buffer) {
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(owner.toBytes()).toString("base64url") }, format: "jwk" });
  return signature.length === 64 && verify(null, Buffer.from(message, "utf8"), key, signature);
}

// One run at a time per agent wallet: the loop, a fresh deposit and a withdrawal never interleave.
const running = new Map<string, Promise<unknown>>();
function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (running.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
  running.set(key, next);
  next.finally(() => { if (running.get(key) === next) running.delete(key); }).catch(() => {});
  return next;
}

async function record(owner: string, pool: string, patch: Partial<AgentWalletRecord>, entry?: Omit<AgentActivity, "ts">) {
  return runtimeStore.updateAgentWallet(owner, pool, (current) => {
    if (!current) throw new Error("Agent wallet record missing.");
    const activity = entry ? [{ ts: Math.floor(Date.now() / 1000), ...entry }, ...current.activity].slice(0, 20) : current.activity;
    return { ...current, ...patch, activity };
  });
}

async function holdings(connection: Connection, owner: PublicKey) {
  const [lamports, ...programs] = await Promise.all([
    connection.getBalance(owner),
    ...[TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map((programId) => connection.getParsedTokenAccountsByOwner(owner, { programId })),
  ]);
  const accounts = programs.flatMap(({ value }) => value.map(({ pubkey, account }) => {
    const info = (account.data as { parsed: { info: { mint: string; state: string; tokenAmount: { amount: string; decimals: number } } } }).parsed.info;
    return { address: pubkey, mint: info.mint, frozen: info.state === "frozen", amount: BigInt(info.tokenAmount.amount), decimals: info.tokenAmount.decimals, program: account.owner };
  }));
  return { lamports, accounts };
}

function sign(agent: Keypair, base64Txs: string[], extra: Keypair[]) {
  return base64Txs.map((base64) => {
    const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
    const required = tx.message.staticAccountKeys.slice(0, tx.message.header.numRequiredSignatures);
    tx.sign([agent, ...extra].filter((key) => required.some((account) => account.equals(key.publicKey))));
    return tx;
  });
}

async function blankTx(connection: Connection, payer: PublicKey, instructions: TransactionInstruction[]) {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions }).compileToV0Message());
}

const exits = new Set(["exit_danger", "close", "park_weekend", "park_session"]);
const headline: Record<string, string> = {
  open: "Opened a range", reenter_open: "Re-opened the range", recenter: "Moved the range to follow the price",
  widen_pre_close: "Widened the range", exit_danger: "Exited to tokens", close: "Exited to tokens",
  park_weekend: "Stepped aside", park_session: "Stepped aside",
};

/** One agent decision: rebalance or exit an open position, or open one from idle funds once any exit cooldown has passed. */
async function decide(owner: string, poolAddress: string, current: AgentWalletRecord) {
  const agent = agentKeypair(owner, poolAddress);
  const pool = await managedPool(poolAddress);
  const policy = uncapped(runtimeStore.readPolicy(), pool);
  const connection = createSolanaConnection();
  const [{ frame, currentPrice }, onchain] = await Promise.all([
    readMarket(pool, policy), fetchDlmmOwnerPositions(pool.address, agent.publicKey, connection),
  ]);
  const signers = Array.from({ length: 4 }, () => Keypair.generate());
  const base = { pool, owner: agent.publicKey, signers: signers.map((key) => key.publicKey), policy, frame };
  let result: Awaited<ReturnType<typeof propose>>;
  if (onchain.data.length) {
    const marked = markOnchainPosition(onchain.data, frame, currentPrice);
    result = await propose({ ...base, before: marked.state, managed: onchain.data.map(({ publicKey }) => publicKey), withdrawable: marked.withdrawable });
  } else {
    if (current.exitedAt && Date.now() / 1000 - current.exitedAt < policy.minRebalanceIntervalSec) return;
    const { lamports, accounts } = await holdings(connection, agent.publicKey);
    const token = (mint: string, decimals: number) => mint === SOL ? 0
      : Number(accounts.filter((account) => account.mint === mint).reduce((sum, account) => sum + account.amount, 0n)) / 10 ** decimals;
    const plan = (solFree: number) => propose({
      ...base, managed: [],
      before: createAgentState(pool.address, 0, {
        x: pool.tokenX.address === SOL ? solFree : token(pool.tokenX.address, pool.tokenX.decimals),
        y: pool.tokenY.address === SOL ? solFree : token(pool.tokenY.address, pool.tokenY.decimals),
      }),
    });
    const sol = lamports / LAMPORTS_PER_SOL;
    // Rent follows the range, so plan once to learn it, then again with exactly what can be deployed.
    result = await plan(Math.max(0, sol - GAS_SOL - 0.05));
    if (result.move?.rentSol !== undefined) result = await plan(Math.max(0, sol - GAS_SOL - result.move.rentSol - 0.005));
  }
  await record(owner, poolAddress, { checkedAt: Math.floor(Date.now() / 1000) });
  if (!result.move) return;
  const { signatures, failure } = await sendInOrder(connection, sign(agent, result.move.transactions.map((tx) => tx.base64Tx), signers));
  const text = `${headline[result.move.kind] ?? "Changed the position"}. ${result.move.reason}`;
  await record(owner, poolAddress, exits.has(result.move.kind) && !failure ? { exitedAt: Math.floor(Date.now() / 1000) } : {},
    failure ? { text: `${headline[result.move.kind] ?? "A move"} failed: ${failure}`, signature: signatures.at(-1), failed: true }
      : { text, signature: signatures.at(-1) });
}

/** Closes every agent position in the pool, then returns all tokens and SOL to the owner. Safe to repeat until it finishes. */
async function returnToOwner(owner: string, poolAddress: string) {
  const agent = agentKeypair(owner, poolAddress);
  const ownerKey = new PublicKey(owner);
  const connection = createSolanaConnection();
  const { data } = await fetchDlmmOwnerPositions(poolAddress, agent.publicKey, connection);
  for (const { publicKey: position } of data) {
    const close = await buildUnsignedDlmmCloseTx({ poolAddress, owner: agent.publicKey, position }, connection);
    const { failure } = await sendInOrder(connection, sign(agent, [close.base64Tx, ...close.additionalTransactions.map((tx) => tx.base64Tx)], []));
    if (failure) throw new Error(`Closing the position failed: ${failure}`);
  }
  const instructions = await sweepInstructions(connection, agent.publicKey, ownerKey);
  const signatures: string[] = [];
  // Three accounts per transaction keeps each well under Solana's size limit.
  for (let start = 0; start < instructions.length; start += 9) {
    const tx = await blankTx(connection, agent.publicKey, instructions.slice(start, start + 9));
    tx.sign([agent]);
    const sent = await sendInOrder(connection, [tx]);
    if (sent.failure) throw new Error(`Returning tokens failed: ${sent.failure}`);
    signatures.push(...sent.signatures);
  }
  const lamports = await connection.getBalance(agent.publicKey, "confirmed");
  if (lamports > BASE_FEE_LAMPORTS) {
    const tx = await blankTx(connection, agent.publicKey, [
      SystemProgram.transfer({ fromPubkey: agent.publicKey, toPubkey: ownerKey, lamports: lamports - BASE_FEE_LAMPORTS }),
    ]);
    tx.sign([agent]);
    const sent = await sendInOrder(connection, [tx]);
    if (sent.failure) throw new Error(`Returning SOL failed: ${sent.failure}`);
    signatures.push(...sent.signatures);
  }
  await record(owner, poolAddress, { status: "closed" }, { text: "Sent everything back to your wallet.", signature: signatures.at(-1) });
}

/** Moves every token the agent holds to the owner's token accounts and closes the agent's accounts, refunding their rent. */
export async function sweepInstructions(connection: Connection, agent: PublicKey, owner: PublicKey) {
  const { accounts } = await holdings(connection, agent);
  // A frozen account can neither send nor close, and one failing instruction would sink the whole sweep.
  return accounts.filter(({ frozen }) => !frozen).flatMap(({ address, mint, amount, decimals, program }) => {
    const done = createCloseAccountInstruction(address, agent, agent, [], program);
    // Wrapped SOL unwraps into the agent wallet by closing its account; the SOL sweep then sends it on.
    if (mint === SOL || amount === 0n) return [done];
    const mintKey = new PublicKey(mint);
    const destination = getAssociatedTokenAddressSync(mintKey, owner, false, program, ASSOCIATED_TOKEN_PROGRAM_ID);
    return [
      createAssociatedTokenAccountIdempotentInstruction(agent, destination, owner, mintKey, program),
      createTransferCheckedInstruction(address, mintKey, destination, agent, amount, decimals, [], program),
      done,
    ];
  });
}

async function run(owner: string, poolAddress: string) {
  return exclusive(`${owner}:${poolAddress}`, async () => {
    const current = runtimeStore.readAgentWallets()[owner]?.[poolAddress];
    if (!current || current.status === "closed") return;
    try {
      if (current.status === "withdrawing") return await returnToOwner(owner, poolAddress);
      if (current.status === "funding") {
        // The transfer may have landed after the request that sent it ended.
        const lamports = await createSolanaConnection().getBalance(agentKeypair(owner, poolAddress).publicKey);
        if (!lamports) return;
        await record(owner, poolAddress, { status: "active" });
      }
      await decide(owner, poolAddress, runtimeStore.readAgentWallets()[owner][poolAddress]);
    } catch (error) {
      const text = error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "The agent check failed.";
      // Repeated transient failures (an RPC or Jupiter hiccup) log once, not every five minutes.
      if (current.activity[0]?.text !== text) {
        logError(`agent ${owner} ${poolAddress}`, error);
        await record(owner, poolAddress, {}, { text, failed: true });
      }
    }
  });
}

/** Starts the five-minute loop once per server process. */
export function startAgentLoop() {
  const flag = globalThis as typeof globalThis & { rangerAgentLoop?: boolean };
  if (flag.rangerAgentLoop || !agentWalletsEnabled()) return;
  flag.rangerAgentLoop = true;
  const tick = async () => {
    for (const [owner, pools] of Object.entries(runtimeStore.readAgentWallets())) {
      for (const pool of Object.keys(pools)) await run(owner, pool).catch(error => logError(`agent ${owner} ${pool}`, error));
    }
  };
  setTimeout(() => void tick(), 30_000);
  setInterval(() => void tick(), LOOP_MS);
}

function ensureNoOpenDeposit(owner: string, pool: string) {
  const agent = runtimeStore.readAgentWallets()[owner]?.[pool];
  if ((agent && agent.status !== "closed") || runtimeStore.readManaged(owner)[pool]) {
    throw new RuntimeInputError("Ranger already manages a deposit for this wallet in this pool. Withdraw it before depositing again.");
  }
}

/** Plans the deposit exactly as a Phantom-approved one, then turns it into a single transfer into the owner's agent wallet. */
export async function prepareAgentDeposit(body: Record<string, unknown>) {
  const owner = publicKey(body.owner, "Owner");
  const pool = await managedPool(body.poolAddress);
  const agent = agentKeypair(owner.toBase58(), pool.address).publicKey;
  ensureNoOpenDeposit(owner.toBase58(), pool.address);
  const preview = await prepareDeposit(body, GAS_SOL + 0.005);
  if (!preview.move) return { poolAddress: pool.address, move: null, note: preview.note };
  const amount = preview.amount ?? Number(body.amount);
  const isSol = body.mint === SOL;
  const connection = createSolanaConnection();
  const instructions: TransactionInstruction[] = [];
  if (!isSol) {
    const mint = new PublicKey(body.mint as string);
    const token = mint.toBase58() === pool.tokenX.address ? pool.tokenX : pool.tokenY;
    const program = (await connection.getAccountInfo(mint))?.owner ?? TOKEN_PROGRAM_ID;
    const source = getAssociatedTokenAddressSync(mint, owner, false, program);
    const destination = getAssociatedTokenAddressSync(mint, agent, false, program);
    instructions.push(
      createAssociatedTokenAccountIdempotentInstruction(owner, destination, agent, mint, program),
      createTransferCheckedInstruction(source, mint, destination, owner, BigInt(Math.floor(amount * 10 ** token.decimals)), token.decimals, [], program),
    );
  }
  const lamports = Math.ceil(((isSol ? amount : 0) + preview.move.rentSol + GAS_SOL) * LAMPORTS_PER_SOL);
  instructions.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: agent, lamports }));
  const funding = await blankTx(connection, owner, instructions);
  const { transactions: _planned, ...move } = preview.move;
  void _planned;
  return {
    poolAddress: pool.address, note: null, amount, agentWallet: agent.toBase58(),
    move: { ...move, transactions: [{ base64Tx: Buffer.from(funding.serialize()).toString("base64"), kind: "meteora" as const }] },
  };
}

/** Sends the owner's signed transfer after checking it only pays into their agent wallet, then lets the agent open. */
export async function fundAgent(body: Record<string, unknown>) {
  const owner = publicKey(body.owner, "Owner");
  const pool = await managedPool(body.poolAddress);
  const ownerId = owner.toBase58();
  const agent = agentKeypair(ownerId, pool.address).publicKey;
  ensureNoOpenDeposit(ownerId, pool.address);
  const raw = Array.isArray(body.transactions) ? body.transactions[0] : undefined;
  if (typeof raw !== "string") throw new RuntimeInputError("Provide the signed transfer.");
  const tx = VersionedTransaction.deserialize(Buffer.from(raw, "base64"));
  const message = TransactionMessage.decompile(tx.message);
  if (!message.payerKey.equals(owner)) throw new RuntimeInputError("The transfer must be paid by the connected wallet.");
  for (const instruction of message.instructions) {
    const program = instruction.programId;
    if (program.equals(SystemProgram.programId)) {
      if (!SystemInstruction.decodeTransfer(instruction).toPubkey.equals(agent)) throw new RuntimeInputError("The transfer must go to your Ranger agent wallet.");
    } else if (program.equals(TOKEN_PROGRAM_ID) || program.equals(TOKEN_2022_PROGRAM_ID)) {
      const [, mint, destination] = instruction.keys.map(({ pubkey }) => pubkey);
      if (!destination?.equals(getAssociatedTokenAddressSync(mint, agent, false, program))) {
        throw new RuntimeInputError("The token transfer must go to your Ranger agent wallet.");
      }
    } else if (!program.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      throw new RuntimeInputError("The transfer contains an unexpected instruction.");
    }
  }
  const createdAt = Math.floor(Date.now() / 1000);
  await runtimeStore.updateAgentWallet(ownerId, pool.address, (current) => ({
    publicKey: agent.toBase58(), createdAt, activity: current?.activity ?? [], status: "funding", exitedAt: undefined,
  }));
  const { signatures, failure } = await sendInOrder(createSolanaConnection(), [tx]);
  if (failure) {
    await record(ownerId, pool.address, { status: "closed" }, { text: `Your deposit transfer failed: ${failure}`, failed: true });
    return { signatures, failure };
  }
  await record(ownerId, pool.address, { status: "active" }, { text: "Received your deposit.", signature: signatures[0] });
  // Opening can take a minute of transactions; the request returns and the panel shows progress.
  void run(ownerId, pool.address);
  return { signatures, failure: null };
}

/** Starts returning everything to the owner, after checking the owner signed the withdrawal in Phantom. */
export async function withdrawAgent(body: Record<string, unknown>) {
  const owner = publicKey(body.owner, "Owner");
  const pool = await managedPool(body.poolAddress);
  const ownerId = owner.toBase58();
  const current = runtimeStore.readAgentWallets()[ownerId]?.[pool.address];
  if (!current || current.status === "closed") throw new RuntimeInputError("Ranger has no agent deposit for this wallet in this pool.");
  const signedAt = typeof body.signedAt === "string" ? body.signedAt : "";
  const age = Math.abs(Date.now() - Date.parse(signedAt)) / 1000;
  if (!(age <= SIGNATURE_WINDOW_SEC) || typeof body.signature !== "string" ||
      !verifyOwnerSignature(owner, withdrawMessage(ownerId, pool, signedAt), Buffer.from(body.signature, "base64"))) {
    throw new RuntimeInputError("The withdrawal must be signed by the connected wallet in the last five minutes.");
  }
  await record(ownerId, pool.address, { status: "withdrawing" }, { text: "Withdrawing to your wallet." });
  void run(ownerId, pool.address);
  return { status: "withdrawing" };
}

/** Each agent deposit for an owner, valued from its position and any idle tokens. */
export async function agentStatuses(ownerId: string): Promise<ManagedStatus[]> {
  const records = Object.entries(runtimeStore.readAgentWallets()[ownerId] ?? {}).filter(([, item]) => item.status !== "closed");
  const connection = createSolanaConnection();
  return Promise.all(records.map(async ([address, item]) => {
    const pool = await managedPool(address);
    const agent = new PublicKey(item.publicKey);
    const policy = uncapped(runtimeStore.readPolicy(), pool);
    const [{ frame, currentPrice }, onchain, held] = await Promise.all([
      readMarket(pool, policy), fetchDlmmOwnerPositions(pool.address, agent, connection), holdings(connection, agent),
    ]);
    const amount = (mint: string, decimals: number) => (mint === SOL ? held.lamports / LAMPORTS_PER_SOL : 0)
      + Number(held.accounts.filter((account) => account.mint === mint).reduce((sum, account) => sum + account.amount, 0n)) / 10 ** decimals;
    const idle = valueUsd({ x: amount(pool.tokenX.address, pool.tokenX.decimals), y: amount(pool.tokenY.address, pool.tokenY.decimals) },
      currentPrice, frame.bar.quoteUsd);
    const marked = onchain.data.length ? markOnchainPosition(onchain.data, frame, currentPrice) : null;
    const range = marked?.range ?? null;
    const deployed = marked?.state.position ? positionValueUsd(marked.state.position, currentPrice, frame.bar.quoteUsd) : 0;
    return {
      poolAddress: pool.address, name: pool.name, positions: onchain.data.map(({ publicKey }) => publicKey.toBase58()),
      price: currentPrice, lowerPrice: range?.lowerPrice ?? 0, upperPrice: range?.upperPrice ?? 0,
      inRange: !!range && currentPrice >= range.lowerPrice && currentPrice <= range.upperPrice,
      valueUsd: deployed + idle, note: null, move: null,
      agent: { wallet: item.publicKey, status: item.status, checkedAt: item.checkedAt ?? null, activity: item.activity.slice(0, 4) },
    } satisfies ManagedStatus;
  }));
}
