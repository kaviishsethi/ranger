import { existsSync, writeFileSync } from "node:fs";
import { loadDirectory } from "../src/server/asset-directory";

async function main() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { assets, fetchedAt } = await loadDirectory();
  const body = JSON.stringify({ fetchedAt, assets }, null, 2) + "\n";
  if (Buffer.byteLength(body) > 1_000_000) throw new Error("Directory exceeds 1 MB.");
  writeFileSync("data/assets/solana.json", body);
  console.log(assets.length, "Solana products as of", fetchedAt);
}
void main();
