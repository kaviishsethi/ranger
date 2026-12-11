import { equityBarEnd, getUsMarketSession } from "../lib/market-hours";
import type { MarketFrame, PolicyConfig } from "../lib/types";
import type { StockRule } from "./agent";

/** Last completed print of the current hour or the preceding partial hour.
 * Never treat a prior day's close as confirmation of a reopened session. */
export function freshEquityPrint(frame: MarketFrame, session: "regular" | "post") {
  const ref = frame.equity;
  const bar = session === "regular" ? ref?.lastRegularClose : ref?.latestExtended;
  if (!bar || ref?.ticker !== frame.pool.equityTicker || bar.session !== session ||
      !(bar.close > 0) || !Number.isFinite(bar.close)) return null;
  const age = frame.ts - equityBarEnd(bar);
  return age >= 0 && age < 3600 ? bar : null;
}

/** Both strategies open only in regular hours. Post-market is hold-only.
 * At the closing boundary no post-market candle has completed yet. */
export function equityParkReason(frame: MarketFrame, policy: PolicyConfig, rule: StockRule): string | null {
  const session = policy.blueprint?.equitySession;
  if (!session || rule === "park") return null;
  if (rule === "settling") return "The opening settlement window is still in progress.";
  if (rule === "pre_close" && session === "regular_only") return "The regular session is ending.";
  if (frame.bar.synthetic || !(frame.bar.volumeUsd > 0)) return "No traded pool candle this hour.";
  const regular = frame.equity?.lastRegularClose;
  if (rule !== "closed_weekday") {
    return freshEquityPrint(frame, "regular") ? null : "Waiting for a completed regular-session stock price.";
  }
  if (session !== "confirmed_post" || getUsMarketSession(frame.ts * 1000).session !== "post") {
    return "Outside the selected trading session.";
  }
  if (!regular || regular.session !== "regular" || !(regular.close > 0) || !Number.isFinite(regular.close)) {
    return "Missing the closing stock price.";
  }
  const close = equityBarEnd(regular);
  if (close !== Date.parse(getUsMarketSession(regular.ts * 1000).nextCloseIso) / 1000 ||
      close > frame.ts || frame.ts - close > 4 * 3600) return "Missing today’s closing stock price.";
  if (close === frame.ts && freshEquityPrint(frame, "regular")) return null;
  const post = freshEquityPrint(frame, "post");
  if (!post || post.ts < close) return "No fresh after-hours stock price.";
  return Math.abs(100 * (frame.bar.usdClose / post.close - 1)) <= policy.maxClosedSpreadPct
    ? null : "After-hours spread exceeds the owner’s closed-market limit.";
}
