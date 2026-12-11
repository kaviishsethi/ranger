import { useState, type ReactNode } from "react";
import { tone, usd } from "@/lib/format";
import type { Portfolio, PortfolioCandidate, PortfolioRequest, PortfolioView } from "@/lib/portfolio";
import { AssetIcon, intervalText, units } from "./portfolio-setup";
import { buttonClass } from "./ui";

const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const when = (iso: string) => `${date.format(new Date(iso))} UTC`;
const source = { snapshot: "Saved market data", live: "Live market data", unavailable: "Market data unavailable" };
const statusLabel = { idle: "Idle", allocated: "Allocation proposed", paused: "Paused", stopped: "Stop triggered" };
const actionLabel = { idle: "Stay idle", open: "Open", hold: "Hold", withdraw: "Withdraw" };
const verdict = { approved: "Passed replay checks", rejected: "Rejected", insufficient_sample: "Insufficient history", abstained: "No selection" };

function Candidate({ pool, symbol }: { pool: PortfolioCandidate; symbol: string }) {
  return (
    <li className="candidate">
      <div className="candidate-name">
        <strong>{pool.poolName}</strong>
        <span className="text-[13px] text-muted" title={pool.poolAddress}>{pool.poolAddress.slice(0, 5)}…{pool.poolAddress.slice(-5)}</span>
      </div>
      <div className="candidate-reason">
        <strong className={pool.action === "withdraw" ? "text-coral" : pool.action === "open" ? "text-green" : ""}>
          {actionLabel[pool.action]}
        </strong>
        <p>{pool.tvlUsd != null && `Liquidity ${usd(pool.tvlUsd)} · `}{pool.lpFeeRate != null && `LP fee ${Number((100 * pool.lpFeeRate).toFixed(4))}% · `}{pool.reason.replace("receipt memos", "memos")}</p>
      </div>
      <div className="candidate-amount">
        <strong>{units(pool.allocatedAmount)} {symbol}</strong>
        {pool.currentUsd > 0 && <span>Current LP {usd(pool.currentUsd)}</span>}
      </div>
    </li>
  );
}

type PlanAction = Exclude<PortfolioRequest["action"], "start">;

export function PortfolioPlan({ data, plan, busy, onAction, locked, resetAccess, children }: {
  data: PortfolioView; plan: Portfolio; busy: PortfolioRequest["action"] | null;
  onAction: (action: PlanAction) => void; locked: boolean; resetAccess: ReactNode; children: ReactNode;
}) {
  const [ending, setEnding] = useState(false);
  const stopped = plan.status === "stopped" || !!plan.stoppedAt;
  const marked = plan.source !== "unavailable";
  const difference = plan.valueUsd - plan.holdUsd;
  const proposed = plan.candidates.reduce((sum, p) => sum + p.allocatedAmount, 0);
  const research = plan.research;
  const history = research?.history;
  const canResearch = !plan.watchOnly && !locked && !stopped && plan.candidates.some((pool) => pool.tier !== "unverified");
  const stop = `${plan.stopLossPct}%`;
  return (
    <section className="plan-live">
      <div className="plan-top">
        <div className="flex items-center gap-3">
          <AssetIcon symbol={plan.symbol} size={44} />
          <div>
            <h1 id="heading-portfolio" tabIndex={-1}>{units(plan.amount)} {plan.symbol}</h1>
            <p>{plan.watchOnly ? "Research only" : plan.mandate === "preserve" ? "Preserve exposure" : "Maximize yield"} · {plan.mode === "model" ? "Simulation" : "Wallet analysis"}</p>
          </div>
        </div>
        {!locked && (!stopped || (plan.mode === "wallet" && !plan.watchOnly)) && <button type="button" className={buttonClass.primary} disabled={!!busy}
          onClick={() => onAction("check")}>{busy === "check" ? "Checking…" : stopped ? "Refresh withdrawals" : "Check now"}</button>}
      </div>
      {children}
      <div role="status" className="plan-decision" data-alert={stopped || plan.status === "paused"}>
        <strong>{statusLabel[plan.status]}</strong>
        <p>{plan.reason}</p>
        {stopped && !plan.watchOnly && <p>Withdrawn tokens remain exposed to price changes. No sale or fill is guaranteed.</p>}
      </div>
      <div className="plan-summary">
        <section>
          <h2>Performance</h2>
          <dl>
            <div><dt>{plan.mode === "model" ? "Modeled value" : "Marked value"}</dt><dd>{marked ? usd(plan.valueUsd) : "Unavailable"}</dd></div>
            <div><dt>Holding {units(plan.amount)} {plan.symbol}</dt><dd>{marked ? usd(plan.holdUsd) : "—"}</dd></div>
            <div><dt>Difference</dt><dd className={marked ? tone(difference) : ""}>{marked ? usd(difference, { signed: true }) : "—"}</dd></div>
          </dl>
        </section>
        <section>
          <h2>Proposed allocation</h2>
          <dl>
            <div><dt>In pools</dt><dd>{marked ? `${units(proposed)} ${plan.symbol}` : "—"}</dd></div>
            <div><dt>Idle</dt><dd>{marked ? `${units(plan.idleAmount)} ${plan.symbol}` : "—"}</dd></div>
          </dl>
          <p>{plan.candidates.some((pool) => pool.action === "withdraw") ? "Pending withdrawals are excluded from idle tokens." : "In token equivalents. Ranger doesn’t move funds."}</p>
        </section>
        <section>
          <h2>Stop loss</h2>
          <dl>
            <div><dt>Starting value</dt><dd>{usd(plan.startUsd)}</dd></div>
            <div><dt>Trigger at −{stop}</dt><dd>{usd(plan.stopUsd)}</dd></div>
            <div><dt>State</dt><dd className={stopped ? "text-coral" : ""}>{stopped ? "Triggered" : marked ? "Not triggered" : "No current price"}</dd></div>
          </dl>
        </section>
      </div>
      <div className="plan-freshness">
        <span>{source[plan.source]}{plan.asOf && (when(plan.asOf) !== when(plan.checkedAt) || stopped || locked) &&
          ` · ${marked ? "" : "Last price "}${when(plan.asOf)}`}</span>
        <span>{stopped ? plan.stoppedAt && `Stopped ${when(plan.stoppedAt)}` : locked ? "Automatic checks need owner access." :
          `Last check ${when(plan.checkedAt)} · Every ${intervalText(data.checkIntervalMs)} while open`}</span>
      </div>
      {(plan.candidates.length > 0 || (!stopped && plan.status !== "paused")) && <section>
        <h2>Discovered pools</h2>
        {plan.candidates.length ? <>
          <div className="candidate candidate-header" aria-hidden><span>Pool</span><span>Proposal</span><span>Allocation</span></div>
          <ul>{plan.candidates.map((pool) => <Candidate key={pool.poolAddress} pool={pool} symbol={plan.symbol} />)}</ul>
        </> : <p className="mt-3">No pools found for {plan.symbol} at the last check.</p>}
      </section>}
      {(canResearch || research) && <section className="plan-research [overflow-wrap:anywhere]">
        <div>
          <h2>Strategy research</h2>
          {research && <div className="mt-3">
            <strong>{research.poolName} · {verdict[research.verdict]}</strong>
            <p>{research.reason}</p>
            <p>{research.mode === "ai" ? history?.model ?? "AI analysis" : history?.fallback ? "AI unavailable · Fixed designs" : "Fixed designs"}{research.testDeltaVsHoldUsd !== null &&
              ` · ${usd(research.testDeltaVsHoldUsd, { signed: true })} vs. holding in the backtest`}</p>
            {history && <details className="mt-3">
              <summary className="cursor-pointer font-medium text-link">View replay evidence</summary>
              <p className="mt-2">{history.reference ? history.reference + " reference · " : "Pool prices only · "}Collected {when(history.fetchedAt)}</p>
              <p>Training trials · {history.designs.join(" · ")}</p>
              {history.selected && <p>Selected for testing · {history.selected}</p>}
              {history.test && <>
                <p>{history.trainingHours} traded hours in training · {history.testHours} in testing · 720 required in each</p>
                <h3 className="mt-3 font-medium text-ink">Held-out profit and loss</h3>
                <dl className="limit-values mt-2 max-w-lg">
                  {[["Proposed strategy", history.test.strategy], ["Hold", history.test.hold],
                    ["Static range", history.test.staticRange], ["Default policy", history.test.baseline]].map(([label, value]) =>
                    <div key={label}><dt>{label}</dt><dd>{usd(Number(value), { signed: true })}</dd></div>)}
                </dl>
              </>}
              <p className="mt-2 text-xs text-muted">Snapshot SHA-256 · {history.sha256}</p>
            </details>}
          </div>}
          {canResearch && <p className="mt-2">{data.aiConfigured ? "Runs a one-time AI comparison. Provider charges may apply." : "Compare strategies using saved historical data."}</p>}
        </div>
        {canResearch && <button type="button" disabled={!!busy} className={buttonClass.secondary} onClick={() => onAction("research")}>
          {busy === "research" ? "Comparing…" : data.aiConfigured ? "Run AI research" : "Compare strategies"}
        </button>}
      </section>}
      {(!locked || stopped) && <form className="plan-end" onSubmit={(e) => {
        e.preventDefault();
        if (ending) onAction("reset");
      }}>
        {ending ? <>
          <p>Clear this plan and stop checks? This won’t withdraw liquidity or move tokens.</p>
          {resetAccess}
          <button type="button" className={buttonClass.secondary} disabled={!!busy} onClick={() => setEnding(false)}>Cancel</button>
          <button type="submit" className={buttonClass.primary} disabled={!!busy}>
            {busy === "reset" ? "Ending…" : "Confirm end"}
          </button>
        </> : <button type="button" disabled={!!busy} className="min-h-11 cursor-pointer text-sm text-coral" onClick={() => setEnding(true)}>End plan</button>}
      </form>}
    </section>
  );
}
