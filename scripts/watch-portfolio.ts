import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { portfolioView, runPortfolio } from "../src/server/portfolio";

if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");

// One foreground process watches the plan it was started for. No private keys,
// transaction submission or accumulating logs. A pending research plan can
// use its configured provider once when history becomes available.
const initial = portfolioView();
if (!initial.portfolio) {
  console.error("Start a plan in Portfolio first.");
  process.exitCode = 1;
} else {
  const id = initial.portfolio.id;
  const controller = new AbortController();
  for (const event of ["SIGINT", "SIGTERM"] as const) process.once(event, () => controller.abort());
  while (!controller.signal.aborted) {
    const current = portfolioView().portfolio;
    if (current?.id !== id || current.stoppedAt) break;
    try {
      const { portfolio } = await runPortfolio({ action: "check", id }, undefined, controller.signal);
      if (portfolio?.id !== id) break;
      console.log(portfolio.checkedAt, portfolio.symbol, portfolio.status, portfolio.reason);
      if (portfolio.stoppedAt) break;
    } catch {
      if (controller.signal.aborted) break;
      console.error(new Date().toISOString(), "Check failed. Review the current plan in Portfolio.");
    }
    await delay(initial.checkIntervalMs, undefined, { signal: controller.signal }).catch(() => undefined);
  }
}
