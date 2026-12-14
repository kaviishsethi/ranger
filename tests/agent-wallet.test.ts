import { createPrivateKey, sign } from "node:crypto";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withdrawMessage } from "../src/lib/agent-message";
import { agentKeypair, fundAgent, verifyOwnerSignature } from "../src/server/agent-wallet";

const SOL_USDC_10BP = "BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y";
const previous = process.env.AGENT_MASTER_SEED;

beforeAll(() => { process.env.AGENT_MASTER_SEED = Buffer.alloc(32, 7).toString("base64"); });
afterAll(() => { if (previous === undefined) delete process.env.AGENT_MASTER_SEED; else process.env.AGENT_MASTER_SEED = previous; });

function signWith(key: Keypair, text: string) {
  const pair = { kty: "OKP", crv: "Ed25519" };
  const privateKey = createPrivateKey({ key: {
    ...pair, d: Buffer.from(key.secretKey.slice(0, 32)).toString("base64url"), x: Buffer.from(key.publicKey.toBytes()).toString("base64url"),
  }, format: "jwk" });
  return sign(null, Buffer.from(text, "utf8"), privateKey);
}

describe("agent wallets", () => {
  it("derives one stable wallet per owner and pool from the master seed", () => {
    const owner = Keypair.generate().publicKey.toBase58();
    const other = Keypair.generate().publicKey.toBase58();
    const first = agentKeypair(owner, SOL_USDC_10BP).publicKey.toBase58();
    expect(agentKeypair(owner, SOL_USDC_10BP).publicKey.toBase58()).toBe(first);
    expect(agentKeypair(other, SOL_USDC_10BP).publicKey.toBase58()).not.toBe(first);
    expect(agentKeypair(owner, "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6").publicKey.toBase58()).not.toBe(first);
  });

  it("accepts a withdrawal only when the owner signed the exact message", () => {
    const owner = Keypair.generate();
    const text = withdrawMessage(owner.publicKey.toBase58(), { name: "SOL / USDC (10bp)", address: SOL_USDC_10BP }, new Date().toISOString());
    const signature = signWith(owner, text);
    expect(verifyOwnerSignature(owner.publicKey, text, signature)).toBe(true);
    expect(verifyOwnerSignature(owner.publicKey, text + " ", signature)).toBe(false);
    expect(verifyOwnerSignature(Keypair.generate().publicKey, text, signature)).toBe(false);
  });

  it("refuses to relay a deposit transfer that pays anyone but the owner's agent wallet", async () => {
    const owner = Keypair.generate();
    const message = new TransactionMessage({
      payerKey: owner.publicKey, recentBlockhash: "11111111111111111111111111111111",
      instructions: [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
    }).compileToV0Message();
    const transaction = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
    await expect(fundAgent({ owner: owner.publicKey.toBase58(), poolAddress: SOL_USDC_10BP, transactions: [transaction] }))
      .rejects.toThrow(/agent wallet/);
  });
});
