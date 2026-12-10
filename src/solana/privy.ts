import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { PrivyClient } from "@privy-io/node";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { PublicKey, SystemInstruction, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { validateLiveEligibility } from "../engine/policy";
import { getPoolByAddress, TRACKED_POOLS } from "../lib/pools";
import type { PolicyConfig } from "../lib/types";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, JUPITER_ROUTER_PROGRAM_ID, JUPITER_V6_PROGRAM_ID,
  METEORA_DLMM_PRO_PROGRAM_ID, METEORA_DLMM_PROGRAM_ID, SPL_MEMO_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "./constants";
import { createSolanaConnection } from "./rpc";

type PolicyCreateParams = Parameters<ReturnType<PrivyClient["policies"]>["create"]>[0];

export const PRIVY_SIGNER_FILE = path.resolve("data/runtime/privy-signer.env");
export const PRIVY_ALLOWED_PROGRAMS: readonly string[] = Object.freeze([
  METEORA_DLMM_PROGRAM_ID, METEORA_DLMM_PRO_PROGRAM_ID, JUPITER_V6_PROGRAM_ID, JUPITER_ROUTER_PROGRAM_ID,
  SPL_MEMO_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID,
]);

export function buildPrivySolanaPolicy(owner: PublicKey): PolicyCreateParams {
  const wrapped = getAssociatedTokenAddressSync(NATIVE_MINT, owner).toBase58();
  const account = owner.toBase58();
  const tokenProgram = {
    field_source: "solana_program_instruction", field: "programId", operator: "in",
    value: [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID],
  } as const;
  const tokenPrograms = { ...tokenProgram, value: [...tokenProgram.value] };
  return {
    version: "1.0",
    name: "Stillwatch Meteora and Jupiter signer",
    chain_type: "solana",
    rules: [
      {
        name: "Meteora, Jupiter, memo, compute and associated token accounts",
        method: "signTransaction",
        action: "ALLOW",
        conditions: [{
          field_source: "solana_program_instruction", field: "programId", operator: "in", value: [...PRIVY_ALLOWED_PROGRAMS],
        }],
      },
      {
        name: "Fund the owner's wrapped SOL account",
        method: "signTransaction",
        action: "ALLOW",
        conditions: [
          { field_source: "solana_system_program_instruction", field: "Transfer.from", operator: "eq", value: account },
          { field_source: "solana_system_program_instruction", field: "Transfer.to", operator: "eq", value: wrapped },
        ],
      },
      {
        name: "Sync wrapped SOL",
        method: "signTransaction",
        action: "ALLOW",
        conditions: [
          tokenPrograms,
          { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "SyncNative" },
        ],
      },
      {
        name: "Initialize the owner's wrapped SOL account",
        method: "signTransaction",
        action: "ALLOW",
        conditions: [
          tokenPrograms,
          { field_source: "solana_token_program_instruction", field: "InitializeAccount3.account", operator: "eq", value: wrapped },
          { field_source: "solana_token_program_instruction", field: "InitializeAccount3.mint", operator: "eq", value: NATIVE_MINT.toBase58() },
          { field_source: "solana_token_program_instruction", field: "InitializeAccount3.owner", operator: "eq", value: account },
        ],
      },
      {
        name: "Unwrap SOL to the owner",
        method: "signTransaction",
        action: "ALLOW",
        conditions: [
          tokenPrograms,
          { field_source: "solana_token_program_instruction", field: "CloseAccount.account", operator: "eq", value: wrapped },
          { field_source: "solana_token_program_instruction", field: "CloseAccount.destination", operator: "eq", value: account },
          { field_source: "solana_token_program_instruction", field: "CloseAccount.authority", operator: "eq", value: account },
        ],
      },
    ],
  };
}

function readSignerConfig() {
  const signer = fs.existsSync(PRIVY_SIGNER_FILE) ? parseEnv(fs.readFileSync(PRIVY_SIGNER_FILE, "utf8")) : process.env;
  return {
    appId: process.env.PRIVY_APP_ID || process.env.NEXT_PUBLIC_PRIVY_APP_ID,
    appSecret: process.env.PRIVY_APP_SECRET,
    signerId: signer.NEXT_PUBLIC_PRIVY_SIGNER_ID,
    policyId: signer.NEXT_PUBLIC_PRIVY_POLICY_ID,
    privateKey: signer.PRIVY_AUTHORIZATION_PRIVATE_KEY,
    ownerPubkey: signer.SOLANA_OWNER_PUBKEY,
  };
}

export function isLiveTradingEnabled() {
  return process.env.LIVE_TRADING_ENABLED === "true";
}

export function isPrivySignerConfigured() {
  const { appId, appSecret, signerId, policyId, privateKey, ownerPubkey } = readSignerConfig();
  return !!(appId && appSecret && signerId && policyId && privateKey && ownerPubkey);
}

export function getProposalOwner() {
  const { ownerPubkey } = readSignerConfig();
  return ownerPubkey ? new PublicKey(ownerPubkey) : undefined;
}

export async function signSolanaTxWithPrivy(walletId: string, base64Tx: string, poolAddress: string, policy: PolicyConfig) {
  const pool = getPoolByAddress(poolAddress);
  if (!pool) throw new Error("Privy signing requires a tracked pool");
  const eligibility = validateLiveEligibility(pool, "live", policy);
  if (!eligibility.allowed) throw new Error(eligibility.reason);
  if (!isLiveTradingEnabled()) throw new Error("Live trading requires LIVE_TRADING_ENABLED=true");
  const { appId, appSecret, signerId, policyId, privateKey, ownerPubkey } = readSignerConfig();
  if (!appId || !appSecret || !signerId || !policyId || !privateKey || !ownerPubkey) {
    throw new Error("Privy signer and policy are required");
  }
  const owner = new PublicKey(ownerPubkey);
  const transaction = VersionedTransaction.deserialize(Buffer.from(base64Tx, "base64"));
  const connection = createSolanaConnection();
  const tables = await Promise.all(transaction.message.addressTableLookups.map(async ({ accountKey }) => {
    const { value } = await connection.getAddressLookupTable(accountKey);
    if (!value) throw new Error("Missing transaction address lookup table");
    return value;
  }));
  const message = TransactionMessage.decompile(transaction.message, { addressLookupTableAccounts: tables });
  if (!message.payerKey.equals(owner) || message.instructions.length === 0) throw new Error("Unexpected Privy transaction payer or instructions");
  const wrapped = getAssociatedTokenAddressSync(NATIVE_MINT, owner);
  const stockAccounts = new Set(TRACKED_POOLS.filter((candidate) => candidate.assetClass === "tokenized_stock")
    .flatMap((candidate) => [candidate.address, candidate.tokenX.address]));
  for (const instruction of message.instructions) {
    if (instruction.keys.some(({ pubkey }) => stockAccounts.has(pubkey.toBase58()))) {
      throw new Error("Privy cannot sign transactions involving tracked tokenized stocks");
    }
    const program = instruction.programId.toBase58();
    if (program === METEORA_DLMM_PROGRAM_ID || program === METEORA_DLMM_PRO_PROGRAM_ID) {
      if (!instruction.keys.some(({ pubkey }) => pubkey.toBase58() === poolAddress)) {
        throw new Error("Meteora transaction does not reference the selected pool");
      }
    }
    if (PRIVY_ALLOWED_PROGRAMS.includes(program)) continue;
    if (instruction.programId.equals(SystemProgram.programId) && SystemInstruction.decodeInstructionType(instruction) === "Transfer") {
      const transfer = SystemInstruction.decodeTransfer(instruction);
      if (transfer.fromPubkey.equals(owner) && transfer.toPubkey.equals(wrapped)) continue;
    }
    if (program === TOKEN_PROGRAM_ID || program === TOKEN_2022_PROGRAM_ID) {
      const [account, target, authority] = instruction.keys;
      const opcode = instruction.data[0];
      if (account?.pubkey.equals(wrapped) && (
        opcode === 17 ||
        (opcode === 9 && target?.pubkey.equals(owner) && authority?.pubkey.equals(owner)) ||
        (opcode === 18 && target?.pubkey.equals(NATIVE_MINT) && instruction.data.subarray(1).equals(owner.toBuffer()))
      )) continue;
    }
    throw new Error("Transaction contains an instruction outside the Stillwatch signer policy");
  }

  const client = new PrivyClient({ appId, appSecret });
  const wallet = await client.wallets().get(walletId);
  if (wallet.chain_type !== "solana" || wallet.address !== ownerPubkey ||
      !wallet.additional_signers.some((signer) => signer.signer_id === signerId && signer.override_policy_ids?.includes(policyId))) {
    throw new Error("The owner has not attached the Stillwatch policy to this wallet signer");
  }
  const key = privateKey.replace(/-----BEGIN [A-Z0-9 ]+-----|-----END [A-Z0-9 ]+-----|\\n|\s+/g, "");
  const signed = await client.wallets().solana().signTransaction(walletId, {
    transaction: base64Tx,
    authorization_context: { authorization_private_keys: [key] },
  });
  return signed.signed_transaction;
}
