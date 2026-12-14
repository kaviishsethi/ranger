"use client";

import clsx from "clsx";
import { manageablePool } from "@/lib/crypto-majors";
import { ListChecks, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { integer, isoDay, pct, prettyReason, tone, usd } from "@/lib/format";
import { EquityChart } from "./equity-chart";
import { actionLabel, OutcomeBadge } from "./receipt-meta";
import { StrategistSection } from "./strategist-section";
import type { AuditEntry, Scorecard, ScorecardPool, StrategistPayload, WeekendAggregate } from "./types";
import { ArrowAction, buttonClass, Disclosure, FigureLabel, SelectChevron, selectClass, Tag } from "./ui";

const Money = ({ value, className }: { value: number; className?: string }) => (
  <span className={clsx("num whitespace-nowrap", tone(value), className)}>{usd(value, { signed: true })}</span>
);

const Nowrap = ({ children }: { children: ReactNode }) => <span className="whitespace-nowrap">{children}</span>;

function jumpToSection(id: "strategist" | "audit") {
  const heading = document.getElementById(id);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start" });
}

function H2({ id, children, sub }: { id: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-col gap-1.5 sm:mb-4">
      <h2 tabIndex={-1} id={id} className="m-0 text-[24px] leading-[1.18] font-semibold tracking-[-0.01em] text-ink sm:text-[26px]">{children}</h2>
      {sub && <p className="m-0 max-w-[62ch] text-[15px] leading-[1.5] text-ink-soft">{sub}</p>}
    </div>
  );
}

export function ScorecardView({ scorecard, strategist, pool, onPoolChange, onInspect, onStrategistUpdated }: {
  scorecard: Scorecard;
  strategist: StrategistPayload;
  pool: string | null;
  onPoolChange: (pool: string | null) => void;
  onInspect: (entry: AuditEntry) => void;
  onStrategistUpdated: () => Promise<void>;
}) {
  const { pools, weekendGapReport: weekend, mistakesAudit: audit, startCapitalUsd } = scorecard;
  // Lead with the pools a visitor can deposit into; the all-pools total stays one line below.
  const depositable = pools.filter((p) => manageablePool(p.pool));
  const lead = depositable.length ? depositable : pools;
  const sumOf = (set: ScorecardPool[], pick: (p: ScorecardPool) => number) => set.reduce((total, p) => total + pick(p), 0);
  const sum = (pick: (p: ScorecardPool) => number) => sumOf(lead, pick);
  const agent = sum((p) => p.agentPnlUsd);
  const hold = sum((p) => p.holdPnlUsd);
  const staticRange = sum((p) => p.staticRangePnlUsd);
  const startTotal = startCapitalUsd * lead.length;
  const scope = depositable.length ? `${lead.length} pools you can deposit into` : `${pools.length} pools`;
  // Windows differ by pool (crypto, stock and DLMM Pro histories have different depths), so the span is read, not assumed.
  const longestDays = Math.round(Math.max(...pools.map((p) => p.toTs - p.fromTs)) / 86_400);

  return (
    <div className="flex flex-col gap-8 sm:gap-10">
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 id="heading-scorecard" tabIndex={-1} className="font-semibold text-ink outline-none">Backtests</h1>
            <p className="text-sm text-ink-soft">
              Historical replay · {pools.length} pools · Up to {longestDays} days of CoinGecko data
            </p>
          </div>
          <nav aria-label="Backtest sections" className="flex flex-wrap gap-2">
            <button type="button" className={clsx(buttonClass.secondary, "max-sm:px-2.5")} onClick={() => jumpToSection("strategist")}><Sparkles aria-hidden size={16} />AI Strategist</button>
            <button type="button" className={clsx(buttonClass.secondary, "max-sm:px-2.5")} onClick={() => jumpToSection("audit")}><ListChecks aria-hidden size={16} />Decision audit</button>
          </nav>
        </div>

        <section aria-label={`Totals across ${scope}`} className="surface p-1.5">
          <div className="grid grid-cols-2 lg:grid-cols-[1.12fr_1fr_1fr_1.2fr]">
            <HeroCell
              lead
              label="Agent net return"
              className="col-span-2 border-b border-line lg:col-span-1 lg:border-r lg:border-b-0"
              note={`Snapshot ${scorecard.snapshot.generatedAt.slice(0, 10)}`}
              scope={`on ${usd(startTotal, { whole: true })}${depositable.length ? ` in ${lead.length} depositable pools` : ""}`}
              sub={`On ${usd(startTotal, { whole: true })} across ${scope}`}
            >
              <Money value={agent} />
            </HeroCell>
            <HeroCell label="Edge vs 50/50 hold" className="border-r border-line" sub={<>50/50 hold <Nowrap>{usd(hold, { whole: true })}</Nowrap></>}>
              <Money value={agent - hold} />
            </HeroCell>
            <HeroCell label="Edge vs static ±10%" className="lg:border-r lg:border-line" sub={<>Static range <Nowrap>{usd(staticRange, { whole: true })}</Nowrap></>}>
              <Money value={agent - staticRange} />
            </HeroCell>
            <HeroCell label="Costs and fees" className="max-lg:hidden" sub={null}>
              <dl className="m-0 flex flex-col gap-1 font-sans text-[13px] leading-[1.35] tracking-normal">
                {([["Fees", sum((p) => p.feesUsd)], ["Impermanent loss", sum((p) => p.impermanentLossUsd)], ["Swap", -sum((p) => p.swapCostsUsd)]] as const).map(([label, value]) => (
                  <div key={label} className="flex items-baseline justify-between gap-3">
                    <dt className="text-ink-soft">{label}</dt>
                    <dd className="m-0 font-medium"><Money value={value} /></dd>
                  </div>
                ))}
              </dl>
            </HeroCell>
          </div>
        </section>
        {depositable.length > 0 && depositable.length < pools.length && <p className="m-0 text-[14px] text-ink-soft">
          All {pools.length} pools, including tokenized stocks and risk tests:
          agent <Money value={sumOf(pools, (p) => p.agentPnlUsd)} /> against <Money value={sumOf(pools, (p) => p.holdPnlUsd)} /> for a 50/50 hold.
        </p>}
      </div>

      <EquitySection scorecard={scorecard} pool={pool} onPoolChange={onPoolChange} />
      <PoolsTable scorecard={scorecard} />
      <StrategistSection strategist={strategist} onUpdated={onStrategistUpdated} />
      <AuditSection weekend={weekend} audit={audit} onInspect={onInspect} />

      <section aria-labelledby="method">
        <H2 id="method">Method and data notes</H2>
        <div className="flex flex-col">
          <Disclosure summary={`Data notes (${scorecard.dataNotes.length})`}>
            <ul className="m-0 flex max-w-[62ch] flex-col gap-2 pl-5 text-[14px] leading-[1.5] text-ink-soft marker:text-muted">
              {scorecard.dataNotes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          </Disclosure>
          <Disclosure summary={`Backtest assumptions (${scorecard.assumptions.length})`}>
            <ol className="m-0 flex max-w-[62ch] flex-col gap-2 pl-5 text-[14px] leading-[1.5] text-ink-soft marker:text-muted">
              {scorecard.assumptions.map((line) => <li key={line}>{line}</li>)}
            </ol>
          </Disclosure>
        </div>
        <p className="mt-4 mb-0 text-[12px] leading-[1.5] text-muted">
          Snapshot {scorecard.snapshot.version} · {scorecard.validationPassed ? "Validated" : "Validation failed"} · SHA-256 <span className="font-mono break-all">{scorecard.snapshot.manifestSha256}</span>
        </p>
      </section>
    </div>
  );
}

function HeroCell({ label, sub, note, scope, lead, className, children }: {
  label: string;
  sub: ReactNode;
  /** A short form of `sub` set beside the lead figure on a phone. */
  scope?: ReactNode;
  /** What the figures are, set beside the label: the backtest and its snapshot date. */
  note?: ReactNode;
  /** The primary figure: set larger, with its scope (`sub`) beside it on a phone so the chart stays above the fold. */
  lead?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={clsx("flex min-w-0 flex-col px-3.5 sm:px-6 sm:py-5", lead ? "gap-1 pt-4 pb-3 sm:gap-1.5" : "gap-1 py-3 sm:gap-1.5", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <FigureLabel className="shrink-0">{label}</FigureLabel>
        {note && <span className="num text-[13px] leading-[1.4] text-ink-soft lg:hidden">{note}</span>}
      </div>
      <div className={clsx("flex flex-wrap items-baseline gap-x-3 leading-[1.1] font-medium tracking-[-0.01em]", lead ? "text-[30px] xl:text-[36px]" : "text-[clamp(18px,5.1vw,26px)]")}>
        {children}
        {lead && <span className="num font-sans text-[13px] leading-[1.4] font-normal tracking-normal text-ink-soft lg:hidden">{scope ?? sub}</span>}
      </div>
      <div className={clsx("num text-[13px] leading-[1.4] text-ink-soft", lead && "max-lg:hidden")}>{sub}</div>
      {note && <div className="num text-[13px] leading-[1.4] text-muted max-lg:hidden">{note}</div>}
    </div>
  );
}

/** Scorecard pools grouped as in Receipts: live crypto venues, tokenized equities, exited pools. */
function poolGroups(pools: ScorecardPool[]) {
  return [
    { label: "Tokenized equities", pools: pools.filter((p) => p.finalStatus !== "exited" && p.pool.assetClass === "tokenized_stock") },
    { label: "Crypto venues", pools: pools.filter((p) => p.finalStatus !== "exited" && p.pool.assetClass === "crypto") },
    { label: "Exited pools", pools: pools.filter((p) => p.finalStatus === "exited") },
  ].filter((group) => group.pools.length > 0);
}

function EquitySection({ scorecard, pool: address, onPoolChange }: {
  scorecard: Scorecard;
  pool: string | null;
  onPoolChange: (pool: string | null) => void;
}) {
  const pool = scorecard.pools.find((p) => p.pool.address === address)
    ?? scorecard.pools.find((p) => manageablePool(p.pool)) ?? scorecard.pools[0];
  return (
    <section aria-labelledby="equity">
      <H2 id="equity" sub={<span className="max-sm:hidden">Each strategy starts with half its capital in each token.</span>}>
        Equity from {usd(scorecard.startCapitalUsd, { whole: true })}
      </H2>
      <EquityChart
        key={pool.pool.address}
        points={pool.equityCurve}
        start={scorecard.startCapitalUsd}
        controls={
          <label className="relative w-full sm:w-fit">
            <span className="sr-only">Pool to chart</span>
            <select
              value={pool.pool.address}
              onChange={(event) => onPoolChange(event.target.value)}
              data-primary-filter=""
              className={clsx(selectClass, "w-full sm:w-[260px]")}
            >
              {poolGroups(scorecard.pools).map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.pools.map((p) => <option key={p.pool.address} value={p.pool.address}>{p.pool.name}</option>)}
                </optgroup>
              ))}
            </select>
            <SelectChevron />
          </label>
        }
        footnote={
          <p className="num m-0 text-[13px] text-muted">
            {integer(pool.candles)} real hourly candles
            {pool.syntheticHours ? `, ${integer(pool.syntheticHours)} empty hours carried at the previous close` : ""}
            {pool.pool.category === "dead" ? " · dead pool" : ""}
          </p>
        }
      />
    </section>
  );
}

/** A horizontally scrolling table region with a fade on the edge that still has columns beyond it. */
function ScrollTable({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => setMore(node.scrollLeft + node.clientWidth < node.scrollWidth - 2);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    node.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", update);
    };
  }, []);
  return (
    <div className={clsx("relative overflow-hidden rounded-[10px] border border-line-strong bg-raised", className)}>
      <div ref={ref} role="region" aria-label={label} tabIndex={0} className="scroll-quiet overflow-x-auto focus-visible:-outline-offset-2">
        {children}
      </div>
      <div
        aria-hidden
        className={clsx(
          "pointer-events-none absolute inset-y-0 right-0 w-12 bg-linear-to-l from-raised to-transparent transition-opacity duration-200",
          more ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}

function PoolTags({ pool }: { pool: ScorecardPool["pool"] }) {
  return (
    <>
      {pool.category === "dead" && <Tag>Dead</Tag>}
      {pool.assetClass === "tokenized_stock" && pool.category !== "dead" && <Tag tone="amber">Stock</Tag>}
    </>
  );
}

/**
 * The per-pool backtest on a phone: one ruled entry per pool with the four figures that decide it, instead of an
 * eleven-column table scrolled sideways. From 640px up the full table takes over.
 */
function PoolLedger({ pools }: { pools: ScorecardPool[] }) {
  return (
    <ul aria-label="Per-pool backtest performance" className="m-0 flex list-none flex-col rounded-[10px] border border-line-strong bg-raised p-0 sm:hidden">
      {pools.map((p) => (
        <li key={p.pool.address} className="flex flex-col gap-2 border-t border-line px-4 py-3.5 first:border-t-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-[19px] leading-[1.2] font-semibold text-ink">{p.pool.name}</span>
            <PoolTags pool={p.pool} />
          </span>
          <dl className="num m-0 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[14px]">
            {([
              ["Agent net", <Money key="a" value={p.agentPnlUsd} />],
              ["Edge vs hold", <Money key="h" value={p.agentPnlUsd - p.holdPnlUsd} />],
              ["Edge vs static", <Money key="s" value={p.agentPnlUsd - p.staticRangePnlUsd} />],
              ["Fees / IL", <span key="f" className="flex flex-wrap gap-1"><Money value={p.feesUsd} /> <span className="text-muted">/</span> <Money value={p.impermanentLossUsd} /></span>],
            ] as [string, ReactNode][]).map(([label, value]) => (
              <div key={label} className="flex min-w-0 flex-col">
                <dt className="text-[12px] text-muted">{label}</dt>
                <dd className="m-0 text-[15px] font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

const thBase = "py-3 pr-4 text-[13px] font-medium whitespace-nowrap text-muted";
const th = `${thBase} text-right`;
const td = "py-3 pr-4 text-right whitespace-nowrap";

function PoolsTable({ scorecard }: { scorecard: Scorecard }) {
  return (
    <section aria-labelledby="pools">
      <H2
        id="pools"
        sub={
          <>
            Fees are what the agent earned, with fee APR on deployed capital. IL (impermanent loss, the value a range gives
            up against simply holding as prices move) and swap are what it paid.
            <span className="max-sm:hidden"> Rebal counts recenters and pre-close widens; False counts exits the audit judged unhelpful.</span>
          </>
        }
      >
        Per-pool backtest performance
      </H2>
      <PoolLedger pools={scorecard.pools} />
      <ScrollTable label="Per-pool backtest table, scrolls sideways" className="max-sm:hidden">
        <table className="num w-full min-w-[1040px] border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-line-strong">
              <th className={clsx(thBase, "sticky left-0 z-10 bg-raised pl-4 text-left sm:pl-5")}>Pool</th>
              <th className={th}>Agent PnL</th>
              <th className={th}>Hold PnL</th>
              <th className={th}>Static PnL</th>
              <th className={th}>Fees (APR)</th>
              <th className={th}>IL</th>
              <th className={th}>Swap</th>
              <th className={th}>Rebal</th>
              <th className={th}>Danger</th>
              <th className={th}>False</th>
              <th className={clsx(th, "pr-4 sm:pr-5")}>In range</th>
            </tr>
          </thead>
          <tbody>
            {scorecard.pools.map((p) => (
              <tr key={p.pool.address} className="border-t border-line first:border-t-0 hover:bg-wash">
                <td className="sticky left-0 z-10 bg-raised py-3 pr-4 pl-4 text-left sm:pl-5">
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <span className="font-semibold text-ink">{p.pool.name}</span>
                    <PoolTags pool={p.pool} />
                  </span>
                </td>
                <td className={td}><Money value={p.agentPnlUsd} /></td>
                <td className={td}><Money value={p.holdPnlUsd} /></td>
                <td className={td}><Money value={p.staticRangePnlUsd} /></td>
                <td className={clsx(td, "text-ink")}>{usd(p.feesUsd)} <span className="text-muted">({pct(p.feeAprPct, { digits: 1 })})</span></td>
                <td className={td}><Money value={p.impermanentLossUsd} /></td>
                <td className={td}><Money value={-p.swapCostsUsd} /></td>
                <td className={clsx(td, "text-ink")}>{p.rebalances}</td>
                <td className={clsx(td, "text-ink")}>{p.dangerExits}</td>
                <td className={clsx(td, p.falseExits ? "text-coral" : "text-ink")}>{p.falseExits}</td>
                <td className={clsx(td, "pr-4 text-ink sm:pr-5")}>{pct(p.timeInRangePct, { digits: 1 })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
    </section>
  );
}

function AuditSection({ weekend, audit, onInspect }: {
  weekend: Scorecard["weekendGapReport"];
  audit: Scorecard["mistakesAudit"];
  onInspect: (entry: AuditEntry) => void;
}) {
  const counts = audit.counts as Record<string, number>;
  const net = audit.netBenefitUsd as Record<string, number>;
  const held = weekend.aggregateWhileAgentDeployed;
  const helpful = ["helpful_exit", "gap_avoided", "helpful_recenter"];
  const costly = ["false_exit", "churn_loss"];
  const total = (keys: string[], from: Record<string, number>) => keys.reduce((s, k) => s + (from[k] ?? 0), 0);

  return (
    <section aria-labelledby="audit">
      <H2
        id="audit"
        sub={
          <>
            Each danger exit, weekend park and recenter is judged against simply keeping the previous position for 24 hours,
            or until Monday’s open plus 30 minutes for weekend parks. Over a weekend, tokenized stocks keep trading on thin
            liquidity while the NYSE is shut.
          </>
        }
      >
        Weekend gaps and decision audit
      </H2>

      <div className="surface p-1.5">
        <div className="grid grid-cols-2 lg:grid-cols-4">
          <AuditFigure label="Weekends, agent vs static" className="border-r border-b border-line lg:border-b-0" value={<Money value={held.netVsStaticUsd} />}>
            Beat the static range in {held.agentBeatStaticWindows} of {held.windows} held windows
          </AuditFigure>
          <AuditFigure label="Weekend gap loss avoided" className="border-b border-line lg:border-r lg:border-b-0" value={<Money value={held.gapLossAvoidedUsd} />}>
            After giving up {usd(held.feesForegoneUsd, { whole: true })} in fees while parked
          </AuditFigure>
          <AuditFigure label="Helpful decisions" className="border-r border-line" value={<Money value={total(helpful, net)} />}>
            {integer(total(helpful, counts))} exits, parks and recenters that paid
          </AuditFigure>
          <AuditFigure label="False exits and churn" value={<Money value={total(costly, net)} />}>
            {integer(total(costly, counts))} decisions that cost money
          </AuditFigure>
        </div>
      </div>

      <p className="mt-3 mb-0 flex max-w-[76ch] gap-2.5 text-[14px] leading-[1.5] text-ink-soft">
        <i aria-hidden className="mt-[7px] size-[7px] shrink-0 rounded-full bg-amber" />
        <span><span className="font-semibold text-ink">Short history.</span> {weekend.historyDisclosure.summary}</span>
      </p>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-8">
        <AuditList title="Top 3 agent wins" entries={audit.topWins.slice(0, 3)} onInspect={onInspect} />
        <AuditList title="Top 3 false exits and misses" entries={audit.worstMistakes.slice(0, 3)} onInspect={onInspect} />
      </div>

      <div className="mt-4 flex flex-col">
        <Disclosure summary={`All ${audit.topWins.length} wins and ${audit.worstMistakes.length} misses`}>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-8">
            <AuditList title="Wins" entries={audit.topWins} onInspect={onInspect} />
            <AuditList title="Misses" entries={audit.worstMistakes} onInspect={onInspect} />
          </div>
        </Disclosure>
        <Disclosure summary="Weekend windows by pool">
          <WeekendDetail weekend={weekend} />
        </Disclosure>
        <Disclosure summary="Scoring method, as the engine records it">
          <div className="flex max-w-[62ch] flex-col gap-3 text-[14px] leading-[1.55] text-ink-soft">
            <p className="m-0">{audit.method}</p>
            <p className="m-0">{weekend.definition}</p>
          </div>
        </Disclosure>
      </div>
    </section>
  );
}

function AuditFigure({ label, value, children, className }: { label: string; value: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex min-w-0 flex-col gap-1.5 px-3.5 py-4 sm:px-6 sm:py-5", className)}>
      <FigureLabel>{label}</FigureLabel>
      <div className="text-[22px] leading-[1.15] font-medium tracking-[-0.01em] sm:text-[26px]">{value}</div>
      <div className="text-[13px] leading-[1.4] text-ink-soft">{children}</div>
    </div>
  );
}

function AuditList({ title, entries, onInspect }: { title: string; entries: AuditEntry[]; onInspect: (entry: AuditEntry) => void }) {
  return (
    <div>
      <h3 className="m-0 mb-2 text-[20px] leading-[1.2] font-semibold text-ink">{title}</h3>
      <ol className="m-0 flex list-none flex-col border-y border-line-strong p-0">
        {entries.map((entry) => (
          <li key={entry.receiptId} className="flex flex-col gap-1.5 border-t border-line py-3.5 first:border-t-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-ink">{entry.poolName}</span>
                <span className="num text-[13px] text-muted">{actionLabel(entry.action)} · {isoDay(entry.ts)}</span>
              </span>
              <OutcomeBadge audit={entry} />
            </div>
            <p className="m-0 text-[14px] leading-[1.5] text-ink-soft">{prettyReason(entry.reason)}</p>
            <ArrowAction
              onClick={() => onInspect(entry)}
              label={`View decision for ${entry.poolName}, ${actionLabel(entry.action)} on ${isoDay(entry.ts)}`}
              data-audit-receipt={entry.receiptId}
              className="w-fit scroll-mt-28 text-[13px]"
            >
              View decision
            </ArrowAction>
          </li>
        ))}
      </ol>
    </div>
  );
}

function AggregateRows({ data }: { data: WeekendAggregate }) {
  return (
    <dl className="m-0 flex flex-col">
      {([
        ["Agent PnL", <Money key="a" value={data.agentWindowPnlUsd} />],
        ["Static range PnL", <Money key="s" value={data.staticWindowPnlUsd} />],
        ["50/50 hold PnL", <Money key="h" value={data.holdWindowPnlUsd} />],
        ["Max weekend spread", data.maxAbsWeekendSpreadPct === null ? "—" : pct(data.maxAbsWeekendSpreadPct)],
        ["Mean Monday gap", data.meanAbsMondayGapPct === null ? "—" : pct(data.meanAbsMondayGapPct)],
      ] as [string, ReactNode][]).map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-3 border-t border-line py-2 text-[14px]">
          <dt className="text-ink-soft">{label}</dt>
          <dd className="num m-0 text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function WeekendDetail({ weekend }: { weekend: Scorecard["weekendGapReport"] }) {
  const launched = new Map(weekend.historyDisclosure.pools.map((p) => [p.name, p]));
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div>
          <h3 className="m-0 text-[19px] font-semibold text-ink">Held into the close · {weekend.aggregateWhileAgentDeployed.windows} windows</h3>
          <AggregateRows data={weekend.aggregateWhileAgentDeployed} />
        </div>
        <div>
          <h3 className="m-0 text-[19px] font-semibold text-ink">Every window · {weekend.aggregate.windows} windows</h3>
          <AggregateRows data={weekend.aggregate} />
        </div>
      </div>
      <ScrollTable label="Weekend windows by pool">
        <table className="num w-full min-w-[860px] border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-line-strong">
              <th className={clsx(thBase, "pl-4 text-left sm:pl-5")}>Pool</th>
              <th className={th}>Windows</th>
              <th className={th}>Agent − static</th>
              <th className={th}>Gap avoided</th>
              <th className={th}>Fees foregone</th>
              <th className={th}>Max spread</th>
              <th className={th}>Mean Monday gap</th>
              <th className={clsx(th, "pr-4 sm:pr-5")}>Candles from</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(weekend.perPool).map(([name, row]) => (
              <tr key={name} className="border-t border-line first:border-t-0">
                <td className="py-3 pr-4 pl-4 text-left font-semibold whitespace-nowrap text-ink sm:pl-5">{name}</td>
                <td className={clsx(td, "text-ink")}>{row.windows}</td>
                <td className={td}><Money value={row.netVsStaticUsd} /></td>
                <td className={td}><Money value={row.gapLossAvoidedUsd} /></td>
                <td className={td}><Money value={-row.feesForegoneUsd} /></td>
                <td className={clsx(td, "text-ink")}>{row.maxAbsWeekendSpreadPct === null ? "—" : pct(row.maxAbsWeekendSpreadPct)}</td>
                <td className={clsx(td, "text-ink")}>{row.meanAbsMondayGapPct === null ? "—" : pct(row.meanAbsMondayGapPct)}</td>
                <td className={clsx(td, "pr-4 font-mono text-[12px] text-ink-soft sm:pr-5")}>
                  {launched.get(name)?.firstCandle ?? "—"}
                  <span className="text-muted"> · launched {launched.get(name)?.poolCreatedAt ?? "—"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
    </div>
  );
}
