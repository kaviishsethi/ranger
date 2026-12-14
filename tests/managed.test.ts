import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { manageablePair } from "../src/lib/crypto-majors";
import { prepareDeposit, sendSigned } from "../src/server/managed";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NVDAX = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const SOL_USDC_10BP = "BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y";
const NVDAX_SOL = "FCn5zw4gAcfRpQgst5ThFuzBGXbbJ6RocVErgC4vJ9j1";

describe("managed deposits", () => {
  it("accepts only pools that pair two distinct crypto majors", () => {
    expect(manageablePair(SOL, USDC)).toBe(true);
    expect(manageablePair(SOL, SOL)).toBe(false);
    expect(manageablePair(NVDAX, SOL)).toBe(false);
  });

  it("refuses tracked tokenized-stock pools before reading any market data", async () => {
    const owner = Keypair.generate().publicKey.toBase58();
    await expect(prepareDeposit({ owner, poolAddress: NVDAX_SOL, mint: SOL, amount: 1, signers: [owner] }))
      .rejects.toThrow(/crypto majors/);
  });

  it("refuses to relay a transaction paid by anyone but the connected wallet", async () => {
    const owner = Keypair.generate();
    const other = Keypair.generate();
    const message = new TransactionMessage({
      payerKey: other.publicKey, recentBlockhash: "11111111111111111111111111111111",
      instructions: [SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: owner.publicKey, lamports: 1 })],
    }).compileToV0Message();
    const tx = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
    await expect(sendSigned({ owner: owner.publicKey.toBase58(), poolAddress: SOL_USDC_10BP, transactions: [tx] }))
      .rejects.toThrow(/paid by the connected wallet/);
  });
});
