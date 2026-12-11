import { deployableShare, type Mandate, type PortfolioCandidate } from "../lib/portfolio";
import { TRACKED_POOLS } from "../lib/pools";

export const assets = Array.from(new Map(TRACKED_POOLS.filter(p => p.equityTicker).map(({ tokenX }) =>
  [tokenX.address, { mint: tokenX.address, symbol: tokenX.symbol, decimals: tokenX.decimals }])).values());

export function validAmount(amount: unknown, decimals: number): amount is number {
  if (typeof amount !== "number" || !(amount > 0)) return false;
  const units = Math.round(amount * 10 ** decimals);
  return Number.isSafeInteger(units) && units > 0 && units / 10 ** decimals === amount;
}

/** Integer units, capped water filling. Never reuse LP inventory or an unconfirmed withdrawal. */
export function allocate(mandate: Mandate, idle: number, price: number, limits: Map<string, number>) {
  const asset = assets.find(a => a.mint === mandate.mint);
  if (!asset || !Number.isFinite(price) || price <= 0 || !Number.isFinite(idle) || idle < 0) throw new Error("Invalid budget");
  const scale = 10 ** asset.decimals;
  const original = Math.round(mandate.amount * scale);
  const budget = Math.floor(original * deployableShare(mandate.mandate));
  const reserve = original - budget;
  let remaining = Math.max(0, Math.min(original, Math.round(idle * scale)) - reserve);
  const sorted = Array.from(limits).filter(([, cap]) => Number.isFinite(cap) && cap > 0).sort((a,b) => a[1] - b[1]);
  const amounts = new Map<string, number>();
  sorted.forEach(([address, cap], i) => {
    const units = Math.min(Math.floor(cap / price * scale), Math.floor(remaining / (sorted.length - i)));
    if (units * price / scale <= 1) return;
    remaining -= units;
    amounts.set(address, units / scale);
  });
  return amounts;
}

export function stopReached(valueUsd: number, stopUsd: number, stoppedAt: string | null) {
  if (!Number.isFinite(valueUsd) || !Number.isFinite(stopUsd) || valueUsd < 0 || stopUsd <= 0) throw new Error("Invalid portfolio mark");
  return stoppedAt !== null || valueUsd <= stopUsd;
}

export function stopCandidates(rows: PortfolioCandidate[]) {
  for (const row of rows) {
    row.allocatedAmount = 0;
    row.action = row.currentUsd > 0 ? "withdraw" : "idle";
    row.reason = row.currentUsd > 0 ? "Stop reached. Withdraw to idle tokens." : "Stop reached. Entries locked.";
  }
}
