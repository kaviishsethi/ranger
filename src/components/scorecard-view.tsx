"use client";

import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { integer, isoDay, pct, prettyReason, tone, usd } from "@/lib/format";
import { EquityChart } from "./equity-chart";
import { actionLabel, OutcomeBadge } from "./receipt-meta";
import type { AuditEntry, Scorecard, WeekendAggregate } from "./types";
import { FigureLabel, Panel, selectClass, Tag } from "./ui";

const Money = ({ value, className }: { value: number; className?: string }) => (
  <span className={clsx("num whitespace-nowrap", tone(value), className)}>{usd(value, { signed: true })}</span>
);

const Nowrap = ({ children }: { children: ReactNode }) => <span className="whitespace-nowrap">{children}</span>;

function H2({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-1">
      <h2 className="m-0 text-[20px] leading-[1.2] font-[480] tracking-[0.02em] text-ink">{children}</h2>
      {sub && <p className="m-0 max-w-[68ch] text-[14.5px] leading-[1.45] text-ink-soft">{sub}</p>}
    </div>
  );
}

export function ScorecardView({ scorecard }: { scorecard: Scorecard }) {
  const { pools, weekendGapReport: weekend, mistakesAudit: audit, startCapitalUsd } = scorecard;
  const sum = (pick: (p: Scorecard["pools"][number]) => number) => pools.reduce((total, p) => total + pick(p), 0);
  const agent = sum((p) => p.agentPnlUsd);
  const hold = sum((p) => p.holdPnlUsd);
  const staticRange = sum((p) => p.staticRangePnlUsd);
  const startTotal = startCapitalUsd * pools.length;

  return (
    <div className="flex flex-col gap-12">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-[24px] leading-[1.2] font-[480] tracking-[0.01em] text-ink">Scorecard</h1>
        <p className="num m-0 text-[15px] text-ink-soft">
          Replay over real CoinGecko pool history · {pools.length} pools · {usd(startCapitalUsd, { whole: true })} each, marked at the last
          candle · snapshot {scorecard.snapshot.generatedAt.slice(0, 10)}
        </p>
      </div>

      {/* Ledger strip: the two edges lead, the absolute figures follow. */}
      <section className={gridStrip("lg:grid-cols-4")} aria-label="Totals across all pools">
        <LedgerCell hero label="Edge vs 50/50 hold" sub={<><Nowrap>Agent {usd(agent, { whole: true })}</Nowrap> · <Nowrap>hold {usd(hold, { whole: true })}</Nowrap></>}>
          <Money value={agent - hold} />
        </LedgerCell>
        <LedgerCell hero label="Edge vs static ±10% range" sub={<>Static range <Nowrap>{usd(staticRange, { whole: true })}</Nowrap></>}>
          <Money value={agent - staticRange} />
        </LedgerCell>
        <LedgerCell label="Agent net" sub={`on ${usd(startTotal, { whole: true })} across ${pools.length} pools`}>
          <Money value={agent} />
        </LedgerCell>
        <LedgerCell label="Fees · IL · swap costs" sub="What the agent earned and paid">
          <dl className="m-0 flex flex-col gap-0.5 text-[15px] leading-[1.35] tracking-normal">
            {([["Fees", sum((p) => p.feesUsd)], ["IL", sum((p) => p.impermanentLossUsd)], ["Swap", -sum((p) => p.swapCostsUsd)]] as const).map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-3">
                <dt className="text-ink-soft">{label}</dt>
                <dd className="m-0"><Money value={value} /></dd>
              </div>
            ))}
          </dl>
        </LedgerCell>
      </section>

      <EquitySection scorecard={scorecard} />
      <PoolsTable scorecard={scorecard} />
      <WeekendSection weekend={weekend} />
      <AuditSection audit={audit} />

      <section>
        <H2>Method and data notes</H2>
        <ul className="m-0 flex max-w-[68ch] flex-col gap-2 pl-5 text-[14.5px] leading-[1.5] text-ink-soft marker:text-muted">
          {scorecard.dataNotes.map((note) => <li key={note}>{note}</li>)}
        </ul>
        <Details summary={`Replay assumptions (${scorecard.assumptions.length})`}>
          <ol className="m-0 flex max-w-[68ch] flex-col gap-2 pl-5 text-[14px] leading-[1.5] text-ink-soft marker:text-muted">
            {scorecard.assumptions.map((line) => <li key={line}>{line}</li>)}
          </ol>
        </Details>
        <p className="mt-5 mb-0 text-[12px] leading-[1.5] tracking-[0.02em] text-muted">
          Full manifest sha256 <span className="font-mono break-all">{scorecard.snapshot.manifestSha256}</span>
        </p>
      </section>
    </div>
  );
}

/** Hairline-divided strip: a 1px gap over the divider colour, so cells never double their borders when they wrap. */
const gridStrip = (cols: string) =>
  clsx("grid grid-cols-2 gap-px overflow-hidden rounded-[12px] bg-line shadow-[inset_0_0_0_1px_var(--color-line)] p-px", cols);

function LedgerCell({ label, sub, hero, children }: { label: string; sub: ReactNode; hero?: boolean; children: ReactNode }) {
  return (
    <div className={clsx("flex min-w-0 flex-col gap-1.5 px-4 py-4 sm:px-5", hero ? "bg-raised" : "bg-panel")}>
      <FigureLabel>{label}</FigureLabel>
      <div className={clsx("leading-[1.15] tracking-[0.01em]", hero ? "text-[24px] font-[480] sm:text-[32px]" : "text-[20px] sm:text-[24px]")}>{children}</div>
      <div className="num text-[12.5px] text-ink-soft">{sub}</div>
    </div>
  );
}

function Details({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="group mt-4">
      <summary className="inline-flex h-11 cursor-pointer list-none items-center gap-2 text-[14px] font-[420] text-link transition-colors duration-300 ease-calm hover:text-lilac [&::-webkit-details-marker]:hidden">
        <ChevronDown aria-hidden className="size-4 transition-transform duration-300 group-open:rotate-180" />
        {summary}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function EquitySection({ scorecard }: { scorecard: Scorecard }) {
  const [address, setAddress] = useState(scorecard.pools[0].pool.address);
  const pool = scorecard.pools.find((p) => p.pool.address === address) ?? scorecard.pools[0];
  return (
    <section>
      <H2 sub="Each strategy starts from the same endowment, half of each token at the first candle, so the lines share an origin.">
        Equity from {usd(scorecard.startCapitalUsd, { whole: true })}
      </H2>
      <Panel className="p-4 sm:p-5">
        <EquityChart
          points={pool.equityCurve}
          start={scorecard.startCapitalUsd}
          controls={
            <label className="relative">
              <span className="sr-only">Pool</span>
              <select value={address} onChange={(event) => setAddress(event.target.value)} data-primary-filter="" className={selectClass}>
                {scorecard.pools.map((p) => <option key={p.pool.address} value={p.pool.address}>{p.pool.name}</option>)}
              </select>
              <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-ink-soft" />
            </label>
          }
        />
        <p className="num mt-3 mb-0 text-[12.5px] text-muted">
          {isoDay(pool.fromTs)} → {isoDay(pool.toTs)} · {integer(pool.candles)} real hourly candles
          {pool.syntheticHours ? `, ${integer(pool.syntheticHours)} empty hours carried at the previous close` : ""}
          {pool.pool.category === "dead" ? " · dead pool" : ""}
        </p>
      </Panel>
    </section>
  );
}

const thBase = "py-2.5 pr-4 text-[12px] font-[400] tracking-[0.02em] whitespace-nowrap text-muted";
const th = `${thBase} text-right`;
const td = "py-3 pr-4 text-right whitespace-nowrap";

function PoolsTable({ scorecard }: { scorecard: Scorecard }) {
  return (
    <section>
      <H2 sub="Fees are the agent’s, with fee APR on deployed capital. IL and swap costs are what the agent paid. Rebal counts recenters and pre-close widens; False counts exits the audit judged unhelpful.">
        All {scorecard.pools.length} pools
      </H2>
      <Panel className="scroll-quiet overflow-x-auto">
        <table className="num w-full min-w-[1040px] border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-line">
              <th className={clsx(thBase, "sticky left-0 z-10 bg-panel pl-4 text-left sm:pl-5")}>Pool</th>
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
              <tr key={p.pool.address} className="border-t border-line first:border-t-0">
                <td className="sticky left-0 z-10 bg-panel py-3 pr-4 pl-4 text-left sm:pl-5">
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <span className="text-ink">{p.pool.name}</span>
                    {p.pool.category === "dead" && <Tag>Dead</Tag>}
                    {p.pool.assetClass === "tokenized_stock" && p.pool.category !== "dead" && <Tag tone="amber">Stock</Tag>}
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
      </Panel>
    </section>
  );
}

function AggregatePanel({ title, note, data }: { title: string; note: string; data: WeekendAggregate }) {
  return (
    <Panel className="flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-[16px] font-[480] text-ink">{title}</h3>
        <p className="num m-0 text-[13px] text-ink-soft">{note}</p>
      </div>
      <div>
        <FigureLabel>Agent vs static range</FigureLabel>
        <div className="mt-1 text-[30px] leading-[1.1] tracking-[0.02em]"><Money value={data.netVsStaticUsd} /></div>
        <div className="num mt-1 text-[13px] text-muted">
          beat static in {data.agentBeatStaticWindows}, trailed in {data.agentTrailedStaticWindows} of {data.windows} windows
        </div>
      </div>
      <dl className="m-0 flex flex-col">
        {([
          ["Agent PnL", <Money key="a" value={data.agentWindowPnlUsd} />],
          ["Static range PnL", <Money key="s" value={data.staticWindowPnlUsd} />],
          ["50/50 hold PnL", <Money key="h" value={data.holdWindowPnlUsd} />],
          ["Gap loss avoided", <Money key="g" value={data.gapLossAvoidedUsd} />],
          ["Fees foregone", <Money key="f" value={-data.feesForegoneUsd} />],
          ["Max weekend spread", data.maxAbsWeekendSpreadPct === null ? "—" : pct(data.maxAbsWeekendSpreadPct)],
          ["Mean Monday gap", data.meanAbsMondayGapPct === null ? "—" : pct(data.meanAbsMondayGapPct)],
        ] as [string, ReactNode][]).map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 border-t border-line py-2 text-[14px]">
            <dt className="text-ink-soft">{label}</dt>
            <dd className="num m-0 text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function WeekendSection({ weekend }: { weekend: Scorecard["weekendGapReport"] }) {
  const all = weekend.aggregate;
  const held = weekend.aggregateWhileAgentDeployed;
  const launched = new Map(weekend.historyDisclosure.pools.map((p) => [p.name, p]));
  return (
    <section>
      <H2 sub="From Friday’s regular close to Monday’s open, xStock pools keep trading on thin liquidity while the reference market is shut. Each window runs from 60 min before the close to 30 min after the next open.">
        Tokenized-stock weekend gaps
      </H2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <AggregatePanel note={`${held.windows} active windows`} title="Windows where the agent held a position into the close" data={held} />
        <AggregatePanel note={`${all.windows} windows`} title="Every window, including pools it had already left" data={all} />
      </div>

      <Panel className="scroll-quiet mt-4 overflow-x-auto">
        <table className="num w-full min-w-[860px] border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-line">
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
                <td className="py-3 pr-4 pl-4 text-left whitespace-nowrap text-ink sm:pl-5">{name}</td>
                <td className={clsx(td, "text-ink")}>{row.windows}</td>
                <td className={td}><Money value={row.netVsStaticUsd} /></td>
                <td className={td}><Money value={row.gapLossAvoidedUsd} /></td>
                <td className={td}><Money value={-row.feesForegoneUsd} /></td>
                <td className={clsx(td, "text-ink")}>{row.maxAbsWeekendSpreadPct === null ? "—" : pct(row.maxAbsWeekendSpreadPct)}</td>
                <td className={clsx(td, "text-ink")}>{row.meanAbsMondayGapPct === null ? "—" : pct(row.meanAbsMondayGapPct)}</td>
                <td className={clsx(td, "pr-4 font-mono text-[12.5px] text-ink-soft sm:pr-5")}>
                  {launched.get(name)?.firstCandle ?? "—"}
                  <span className="text-muted"> · launched {launched.get(name)?.poolCreatedAt ?? "—"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <div className="mt-4 flex gap-3 rounded-[12px] bg-amber/8 px-4 py-3 shadow-[inset_0_0_0_1px_rgba(240,168,48,0.28)] sm:px-5">
        <i aria-hidden className="mt-[7px] size-[7px] shrink-0 rounded-full bg-amber" />
        <p className="m-0 max-w-[68ch] text-[14px] leading-[1.5] text-ink-soft">
          <span className="font-[480] text-ink">Short history. </span>
          {weekend.historyDisclosure.summary}
        </p>
      </div>
      <Details summary="How the windows are scored">
        <p className="m-0 max-w-[68ch] text-[14px] leading-[1.5] text-ink-soft">{weekend.definition}</p>
      </Details>
    </section>
  );
}

const auditLabels: { key: AuditEntry["label"]; label: string }[] = [
  { key: "helpful_exit", label: "Helpful exits" },
  { key: "gap_avoided", label: "Weekend gaps avoided" },
  { key: "helpful_recenter", label: "Helpful recenters" },
  { key: "false_exit", label: "False exits" },
  { key: "churn_loss", label: "Churn recenters" },
];

function AuditSection({ audit }: { audit: Scorecard["mistakesAudit"] }) {
  const counts = audit.counts as Record<string, number>;
  const net = audit.netBenefitUsd as Record<string, number>;
  return (
    <section>
      <H2 sub={audit.method}>Mistakes and false exits</H2>
      <div className={gridStrip("sm:grid-cols-3 lg:grid-cols-5")}>
        {auditLabels.map(({ key, label }) => (
          <div key={key} className="flex flex-col gap-1 bg-panel px-4 py-4 sm:px-5">
            <FigureLabel>{label}</FigureLabel>
            <span className="num text-[22px] tracking-[0.02em] text-ink">{counts[key] ?? 0}</span>
            <Money value={net[key] ?? 0} className="text-[13px]" />
          </div>
        ))}
        {/* Fills the last cell of the 2- and 3-column layouts so the divider grid stays closed. */}
        <div aria-hidden className="bg-panel lg:hidden" />
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <AuditList title="Worst decisions" entries={audit.worstMistakes} />
        <AuditList title="Best decisions" entries={audit.topWins} />
      </div>
    </section>
  );
}

function AuditList({ title, entries }: { title: string; entries: AuditEntry[] }) {
  return (
    <Panel className="p-1.5">
      <h3 className="m-0 px-3 pt-3 pb-2 text-[15px] font-[480] text-ink sm:px-4">{title}</h3>
      <ol className="m-0 flex list-none flex-col p-0">
        {entries.map((entry) => (
          <li key={entry.receiptId} className="flex flex-col gap-1.5 border-t border-line px-3 py-3 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate text-[14.5px] text-ink">{entry.poolName}</span>
                <span className="num text-[12.5px] text-muted">{actionLabel(entry.action)} · {isoDay(entry.ts)}</span>
              </span>
              <OutcomeBadge audit={entry} />
            </div>
            <p className="m-0 text-[13.5px] leading-[1.45] text-ink-soft">{prettyReason(entry.reason)}</p>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
