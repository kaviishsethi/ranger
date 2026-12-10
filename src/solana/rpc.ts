import { Connection, VersionedTransaction, type Transaction } from "@solana/web3.js";

export function getSolanaRpcUrl() {
  return process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
}

export function createSolanaConnection() {
  return new Connection(getSolanaRpcUrl(), {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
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
