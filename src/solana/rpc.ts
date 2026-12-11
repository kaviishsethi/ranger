import { Connection, VersionedTransaction, type Transaction } from "@solana/web3.js";

export function getSolanaRpcUrl() {
  const explicit = process.env.SOLANA_RPC_URL?.trim();
  if (explicit) return explicit;
  const heliusKey = process.env.HELIUS_API_KEY?.trim();
  if (heliusKey) return `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`;
  return "https://api.mainnet-beta.solana.com";
}

export function createSolanaConnection(signal?: AbortSignal) {
  return new Connection(getSolanaRpcUrl(), {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, {
      ...init,
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    }),
  });
}

export function solanaRpcEndpoint(connection: Connection) {
  // RPC providers can put credentials in the URL path or query.
  return new URL(connection.rpcEndpoint).origin;
}

export function unsignedPayload(transaction: Transaction, summary: string) {
  return {
    base64Tx: transaction.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"),
    instructionsCount: transaction.instructions.length,
    summary,
  };
}

export type UnsignedPayload = ReturnType<typeof unsignedPayload>;

export async function simulateBase64Transaction(
  base64Tx: string, connection = createSolanaConnection(),
) {
  const transaction = VersionedTransaction.deserialize(Buffer.from(base64Tx, "base64"));
  return (await connection.simulateTransaction(transaction, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
  })).value;
}

export function fetchParsedTransaction(signature: string, connection = createSolanaConnection()) {
  return connection.getParsedTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 1,
  });
}
