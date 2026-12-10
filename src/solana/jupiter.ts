import { VersionedTransaction } from "@solana/web3.js";
import type { PolicyConfig } from "../lib/types";
import { readJson, readNumber, readObject, readString, request } from "../server/http";

const swapApi = "https://lite-api.jup.ag/swap/v1";

export interface JupiterQuoteInput {
  inputMint: string;
  outputMint: string;
  amount: bigint;
  policy: Pick<PolicyConfig, "maxSwapCostBps">;
  slippageBps?: number;
  ownerPubkey?: string;
}

export async function fetchJupiterQuote(input: JupiterQuoteInput) {
  const slippageBps = input.slippageBps ?? Math.min(25, Math.floor(input.policy.maxSwapCostBps));
  if (input.amount <= 0n || !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) {
    throw new Error("Invalid Jupiter quote amount or slippage");
  }
  const url = new URL(`${swapApi}/quote`);
  url.search = new URLSearchParams({
    inputMint: input.inputMint,
    outputMint: input.outputMint,
    amount: input.amount.toString(),
    slippageBps: String(slippageBps),
  }).toString();
  const endpoint = url.toString();
  const quote = readObject(await readJson(await request(endpoint), endpoint), "Jupiter quote");
  if (quote.inputMint !== input.inputMint || quote.outputMint !== input.outputMint ||
      quote.inAmount !== input.amount.toString() || !Array.isArray(quote.routePlan) || quote.routePlan.length === 0) {
    throw new Error("Jupiter returned a mismatched quote");
  }
  const impact = readNumber(quote.priceImpactPct, "Jupiter price impact");
  const quotedSlippageBps = readNumber(quote.slippageBps, "Jupiter slippage");
  if (quotedSlippageBps !== slippageBps) throw new Error("Jupiter returned an unexpected slippage tolerance");
  const estimatedCostBps = impact * 10_000 + quotedSlippageBps;
  const withinPolicy = estimatedCostBps <= input.policy.maxSwapCostBps;
  const fetchedAt = new Date().toISOString();
  let swapBase64Tx: string | undefined;
  if (input.ownerPubkey && withinPolicy) {
    const swapEndpoint = `${swapApi}/swap`;
    const response = await request(swapEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: input.ownerPubkey, wrapAndUnwrapSol: true }),
    });
    const swap = readObject(await readJson(response, swapEndpoint), "Jupiter swap proposal");
    swapBase64Tx = readString(swap.swapTransaction, "Jupiter unsigned transaction");
    const transaction = VersionedTransaction.deserialize(Buffer.from(swapBase64Tx, "base64"));
    if (transaction.signatures.some((signature) => signature.some(Boolean))) {
      throw new Error("Jupiter returned a signed transaction");
    }
  }
  return { quote, estimatedCostBps, withinPolicy, endpoint, fetchedAt, swapBase64Tx };
}
