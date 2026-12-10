import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PrivyClient, generateP256KeyPair } from "@privy-io/node";
import { PublicKey } from "@solana/web3.js";
import { buildPrivySolanaPolicy, isPrivySignerConfigured, PRIVY_SIGNER_FILE } from "../src/solana/privy";

if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");

async function setup() {
  if (isPrivySignerConfigured() || fs.existsSync(PRIVY_SIGNER_FILE)) {
    console.log("Stillwatch signer credentials already exist. Revoke the old signer in Privy before rotating.");
    return;
  }
  const appId = process.env.PRIVY_APP_ID || process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  const appSecret = process.env.PRIVY_APP_SECRET;
  if (!appId || !appSecret || !process.env.SOLANA_OWNER_PUBKEY) {
    throw new Error("Set the Privy app ID, app secret, and SOLANA_OWNER_PUBKEY before running setup.");
  }
  const owner = new PublicKey(process.env.SOLANA_OWNER_PUBKEY);
  const client = new PrivyClient({ appId, appSecret });
  const keypair = await generateP256KeyPair();
  const policy = await client.policies().create(buildPrivySolanaPolicy(owner));
  const quorum = await client.keyQuorums().create({
    display_name: "stillwatch-agent",
    authorization_threshold: 1,
    public_keys: [keypair.publicKey],
  });
  const credentials = {
    NEXT_PUBLIC_PRIVY_SIGNER_ID: quorum.id,
    NEXT_PUBLIC_PRIVY_POLICY_ID: policy.id,
    PRIVY_AUTHORIZATION_PRIVATE_KEY: keypair.privateKey,
    SOLANA_OWNER_PUBKEY: owner.toBase58(),
  };
  fs.mkdirSync(path.dirname(PRIVY_SIGNER_FILE), { recursive: true, mode: 0o700 });
  const temporary = `${PRIVY_SIGNER_FILE}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, Object.entries(credentials).map(([key, value]) =>
      `${key}=${JSON.stringify(value)}\n`).join(""), { flag: "wx", mode: 0o600 });
    fs.linkSync(temporary, PRIVY_SIGNER_FILE);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  console.log(`Created signer ${quorum.id} and policy ${policy.id}. Add the signer to the owner wallet with this policy override.`);
  console.log("Stored the authorization key in data/runtime/privy-signer.env with owner-only permissions.");
}

try {
  await setup();
} catch (error) {
  console.error(error instanceof Error && error.message.startsWith("Set the Privy")
    ? error.message
    : "Privy signer setup failed. Check the owner public key, app credentials, and Privy policy configuration.");
  process.exitCode = 1;
}
