import { verifyPortfolioStudy } from "../src/server/portfolio";

try {
  const { trials, verdict, snapshotSha256 } = verifyPortfolioStudy();
  console.log(`Reproduced ${trials} trials · ${verdict} · SHA-256 ${snapshotSha256}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Portfolio study verification failed.");
  process.exitCode = 1;
}
