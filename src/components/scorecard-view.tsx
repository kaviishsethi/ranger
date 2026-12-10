"use client";

import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { humanize, integer, isoDay, pct, tone, usd } from "@/lib/format";
import { EquityChart, series } from "./equity-chart";
import { OutcomeBadge } from "./receipt-meta";
import type { AuditEntry, Scorecard, WeekendAggregate } from "./types";
import { CoinGeckoCredit, Eyebrow, Panel, Tag } from "./ui";

const Money = ({ value, className }: { value: number; className?: string }) => (
  <span className={clsx("num", tone(value), className)}>{usd(value, { signed: true })}</span>
);

function H2({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-1">
      <h2 className="m-0 text-[20px] leading-[1.2] font-[480] tracking-[0.02em] text-ink">{children}</h2>
      {sub && <p className="m-0 max-w-[72ch] text-[14.5px] leading-[1.45] text-ink-soft">{sub}</p>}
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
        <h1 className="m-0 text-[24px] leading-[1.2] font-[480] tracking-[0.02em] text-ink">Scorecard</h1>
        <p className="num m-0 text-[15px] text-ink-soft">
          Replay over real CoinGecko pool history · {pools.length} pools · {usd(startCapitalUsd, { whole: true })} each, marked at the last
          candle · snapshot {scorecard.snapshot.generatedAt.slice(0, 10)}
        </p>
      </div>

      {/* Ledger strip */}
      <section className={gridStrip("lg:grid-cols-4")} aria-label="Totals across all pools">
        <LedgerCell label="Agent net" sub={`of ${usd(startTotal, { whole: true })} across ${pools.length} pools`}>
          <Money value={agent} />
        </LedgerCell>
        <LedgerCell label="50/50 hold" sub={<>Agent {usd(agent - hold, { signed: true })} vs hold</>}>
          <Money value={hold} />
        </LedgerCell>
        <LedgerCell label="Static ±10% range" sub={<>Agent {usd(agent - staticRange, { signed: true })} vs static</>}>
          <Money value={staticRange} />
        </LedgerCell>
        <LedgerCell label="Fees / IL / Swap costs" sub="What the agent earned and paid, all pools">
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
        <ul className="m-0 flex max-w-[80ch] flex-col gap-2 pl-5 text-[14.5px] leading-[1.5] text-ink-soft marker:text-muted">
          {scorecard.dataNotes.map((note) => <li key={note}>{note}</li>)}
        </ul>
        <Details summary={`Replay assumptions (${scorecard.assumptions.length})`}>
          <ol className="m-0 flex max-w-[80ch] flex-col gap-2 pl-5 text-[14px] leading-[1.5] text-ink-soft marker:text-muted">
            {scorecard.assumptions.map((line) => <li key={line}>{line}</li>)}
          </ol>
        </Details>
        <div className="mt-5 flex flex-col gap-1">
          <CoinGeckoCredit extra={<> · Pool fees and TVL from the Meteora DLMM API · NYSE reference bars from Yahoo Finance</>} />
          <p className="m-0 text-[12px] tracking-[0.02em] text-muted">
            Snapshot {scorecard.snapshot.version} · manifest sha256 <span className="font-mono break-all">{scorecard.snapshot.manifestSha256}</span>
            {scorecard.validationPassed ? " · validation passed" : " · validation failed"}
          </p>
        </div>
      </section>
    </div>
  );
}

/** Hairline-divided strip: a 1px gap over the divider colour, so cells never double their borders when they wrap. */
const gridStrip = (cols: string) =>
  clsx("grid grid-cols-2 gap-px overflow-hidden rounded-[12px] bg-line shadow-[inset_0_0_0_1px_var(--color-line)] p-px", cols);

function LedgerCell({ label, sub, children }: { label: string; sub: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 bg-panel px-4 py-4 sm:px-5">
      <Eyebrow>{label}</Eyebrow>
      <div className="text-[22px] leading-[1.15] tracking-[0.02em] sm:text-[26px]">{children}</div>
      <div className="num text-[12.5px] text-muted">{sub}</div>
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
  const last = pool.equityCurve[pool.equityCurve.length - 1];
  return (
    <section>
      <H2 sub="Each strategy starts from the same endowment, half of each token at the first candle, so the lines share an origin.">
        Equity from {usd(scorecard.startCapitalUsd, { whole: true })}
      </H2>
      <Panel className="p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <label className="relative">
            <span className="sr-only">Pool</span>
            <select
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              className="h-11 cursor-pointer appearance-none rounded-full bg-glass pr-10 pl-4 text-[14px] font-[420] text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] transition-colors duration-300 ease-calm outline-none hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-lilac sm:h-10"
            >
              {scorecard.pools.map((p) => <option key={p.pool.address} value={p.pool.address}>{p.pool.name}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-4 size-4 -translate-y-1/2 text-ink-soft" />
          </label>
          <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-[13px]" aria-label="Legend with final equity">
            {series.map((s) => (
              <li key={s.key} className="flex items-center gap-2 text-ink-soft">
                <svg width="16" height="4" aria-hidden><line x1="0" y1="2" x2="16" y2="2" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} /></svg>
                {s.label}
                <span className="num text-ink">{usd(last[s.key])}</span>
              </li>
            ))}
          </ul>
        </div>
        <EquityChart points={pool.equityCurve} start={scorecard.startCapitalUsd} />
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
        <Eyebrow>{note}</Eyebrow>
        <h3 className="m-0 text-[16px] font-[480] text-ink">{title}</h3>
      </div>
      <div>
        <Eyebrow>Agent vs static range</Eyebrow>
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
      <H2 sub="From Friday’s regular close to Monday’s open, xStock pools keep trading on thin liquidity while the reference market is shut. Each window runs from the close − 60 min − 1 h to the next open + 30 min.">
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
        <p className="m-0 max-w-[90ch] text-[14px] leading-[1.5] text-ink-soft">
          <span className="font-[480] text-ink">Short history. </span>
          {weekend.historyDisclosure.summary}
        </p>
      </div>
      <Details summary="How the windows are scored">
        <p className="m-0 max-w-[80ch] text-[14px] leading-[1.5] text-ink-soft">{weekend.definition}</p>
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
            <Eyebrow>{label}</Eyebrow>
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
                <span className="font-mono text-[12px] text-muted">{humanize(entry.action)} · {isoDay(entry.ts)}</span>
              </span>
              <OutcomeBadge audit={entry} />
            </div>
            <p className="m-0 line-clamp-2 text-[13.5px] leading-[1.45] text-ink-soft">{entry.reason}</p>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
