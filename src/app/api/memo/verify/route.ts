import { apiResponse, readRequestObject } from "@/server/api";
import { RuntimeInputError } from "@/server/runtime-store";
import { parseReceiptMemo, verifyOnchainMemoSignature } from "@/solana/memo";

export const dynamic = "force-dynamic";

export const POST = (request: Request) => apiResponse(async () => {
  const { memo, signature } = await readRequestObject(request);
  if (typeof memo !== "string") throw new RuntimeInputError("A receipt memo string is required.");
  let parsed;
  try {
    parsed = parseReceiptMemo(memo);
  } catch (error) {
    throw new RuntimeInputError((error as Error).message);
  }
  if (signature === undefined) return { parsed, onchain: null, verified: null };
  if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
    throw new RuntimeInputError("Invalid Solana signature.");
  }
  const onchain = await verifyOnchainMemoSignature(signature);
  return { parsed, onchain, verified: onchain.memos.includes(memo) };
}, "Solana RPC memo verification failed.", 502);
