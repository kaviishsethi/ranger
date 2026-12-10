"use client";

import clsx from "clsx";
import { ChevronDown, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { isoDay, usd, utc } from "@/lib/format";
import { EvidenceDrawer } from "./evidence-drawer";
import { ActionBadge, OutcomeBadge, receiptSummary } from "./receipt-meta";
import type { Position, Receipt, ReceiptsPayload } from "./types";
import { chipClass, fetchJson, selectClass } from "./ui";

type Source = "all" | "runtime" | "replay";
type Outcome = "all" | "danger" | "market_hours" | "audit";
type Verdict = "mistakes" | "wins";

const sources: { value: Source; label: string }[] = [
  { value: "all", label: "All" },
  { value: "runtime", label: "Live checks" },
  { value: "replay", label: "Replay" },
];

// Four choices per bar; the audit verdict is a second, smaller decision that appears only once Audit is chosen.
const outcomes: { value: Outcome; label: string }[] = [
  { value: "all", label: "All" },
  { value: "danger", label: "Danger exits" },
  { value: "market_hours", label: "Market hours" },
  { value: "audit", label: "Audited" },
];

const verdicts: { value: Verdict; label: string }[] = [
  { value: "mistakes", label: "Misses" },
  { value: "wins", label: "Wins" },
];

const PAGE = 50;

interface Filters { source: Source; outcome: Outcome; verdict: Verdict; pool: string | null; limit: number }

function toQuery({ source, outcome, verdict, pool, limit }: Filters) {
  const query = new URLSearchParams({ source, outcome: outcome === "audit" ? verdict : outcome, limit: String(limit) });
  if (pool) query.set("pool", pool);
  return query.toString();
}

/** "Replay · Danger exits · SOL / USDC": the filter that produced a set of rows, in the bar's own words. */
function describe(filters: Filters, poolName: (address: string) => string) {
  const parts = [
    filters.source === "all" ? "All sources" : sources.find((s) => s.value === filters.source)!.label,
    filters.outcome === "audit"
      ? `Audited ${verdicts.find((v) => v.value === filters.verdict)!.label.toLowerCase()}`
      : filters.outcome === "all" ? "All outcomes" : outcomes.find((o) => o.value === filters.outcome)!.label,
    filters.pool ? poolName(filters.pool) : "All pools",
  ];
  return parts.join(" · ");
}

export function ReceiptsView({ initial, pools, pool, onPoolChange, refreshKey }: {
  initial: ReceiptsPayload;
  pools: Position[];
  pool: string | null;
  onPoolChange: (pool: string | null) => void;
  refreshKey: number;
}) {
  const [source, setSource] = useState<Source>("all");
  const [outcome, setOutcome] = useState<Outcome>("all");
  const [verdict, setVerdict] = useState<Verdict>("mistakes");
  const [limit, setLimit] = useState(PAGE);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<Receipt | null>(null);

  const filters: Filters = { source, outcome, verdict, pool, limit };
  const query = toQuery(filters);
  const key = `${query}#${refreshKey}#${retry}`;
  // The rows on screen and the filters that produced them travel together, so retained rows are never mislabelled.
  // `initial` was rendered on the server for the deep-linked pool (or all pools), with default filters.
  const [shownSet, setShownSet] = useState<{ key: string; filters: Filters; payload: ReceiptsPayload }>(() => {
    const first: Filters = { source: "all", outcome: "all", verdict: "mistakes", pool, limit: PAGE };
    return { key: `${toQuery(first)}#${refreshKey}#0`, filters: first, payload: initial };
  });
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    if (shownSet.key === key) return;
    const controller = new AbortController();
    const requested = { source, outcome, verdict, pool, limit };
    fetchJson<ReceiptsPayload>(`/api/receipts?${query}`, { signal: controller.signal }).then(
      (payload) => {
        setShownSet({ key, filters: requested, payload });
        setFailure(null);
      },
      (error: Error) => {
        if (!controller.signal.aborted) setFailure({ key, message: error.message });
      },
    );
    return () => controller.abort();
    // `query` and `key` carry every filter; the effect reruns exactly when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const failed = failure?.key === key ? failure.message : null;
  const loading = shownSet.key !== key && !failed;
  const stale = shownSet.key.split("#")[0] !== query;
  const { receipts, total } = shownSet.payload;
  const nameOf = new Map(pools.map((p) => [p.address, p.name]));
  const poolName = (address: string) => nameOf.get(address) ?? address.slice(0, 8);
  const days = groupByDay(receipts);

  function update(change: () => void) {
    change();
    setLimit(PAGE);
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-[24px] leading-[1.2] font-[480] tracking-[0.01em] text-ink">Receipts</h1>
        <p className="num m-0 text-[15px] text-ink-soft">
          Every action with the data that drove it · {total.toLocaleString("en-US")} matching
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative w-full sm:w-auto">
            <span className="sr-only">Pool</span>
            <select
              data-primary-filter=""
              value={pool ?? ""}
              onChange={(event) => update(() => onPoolChange(event.target.value || null))}
              className={clsx(selectClass, "w-full sm:w-auto")}
            >
              <option value="">All pools</option>
              {pools.map((p) => <option key={p.address} value={p.address}>{p.name}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-ink-soft" />
          </label>
          <Segmented label="Receipt source" options={sources} value={source} onChange={(value) => update(() => setSource(value))} />
          <Segmented label="Outcome" options={outcomes} value={outcome} onChange={(value) => update(() => setOutcome(value))} />
        </div>
        {outcome === "audit" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Segmented label="Audit verdict" options={verdicts} value={verdict} onChange={(value) => update(() => setVerdict(value))} fit />
            <p className="m-0 max-w-[68ch] text-[13px] leading-[1.45] text-muted">
              Judged against keeping the previous position for 24 h, or until Monday’s open + 30 min for weekend parks.
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 empty:hidden" aria-live="polite">
        {failed && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-coral/10 px-4 py-3 shadow-[inset_0_0_0_1px_rgba(236,154,154,0.32)]">
            <p className="m-0 min-w-0 text-[14px] leading-[1.45] text-ink">
              Couldn’t load {describe(filters, poolName)}. <span className="text-ink-soft">{failed}</span>
            </p>
            <button type="button" className={clsx(chipClass(false), "gap-1.5")} onClick={() => setRetry((n) => n + 1)}>
              <RotateCw aria-hidden className="size-3.5" />
              Retry
            </button>
          </div>
        )}
        {stale && !loading && receipts.length > 0 && (
          <p className="m-0 text-[13px] text-muted">Still showing {describe(shownSet.filters, poolName)}.</p>
        )}
      </div>

      <div className="relative flex flex-col gap-6" aria-busy={loading}>
        {/* Rows stay fully readable while a filter loads; progress is a hairline above them. */}
        {loading && <div className="progress-line absolute inset-x-0 -top-3" role="progressbar" aria-label="Loading receipts" />}
        {days.map(([day, list]) => (
          <section key={day} aria-label={day}>
            <h2 className="num mb-2 text-[12.5px] font-[420] text-muted">{day}</h2>
            <ol className="m-0 flex list-none flex-col rounded-[12px] bg-panel p-1 shadow-[inset_0_0_0_1px_var(--color-line)]">
              {list.map((receipt, index) => (
                <li key={`${receipt.source}:${receipt.id}`} className={clsx(index > 0 && "border-t border-line")}>
                  <ReceiptRow receipt={receipt} poolName={poolName(receipt.poolAddress)} onOpen={() => setSelected(receipt)} />
                </li>
              ))}
            </ol>
          </section>
        ))}
        {receipts.length === 0 && !loading && !failed && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-panel px-5 py-5 text-[15px] text-ink-soft shadow-[inset_0_0_0_1px_var(--color-line)]">
            {source === "runtime" ? "No live checks yet. Run check writes the first receipts." : "No receipts match these filters."}
            {(source !== "all" || outcome !== "all" || pool) && (
              <button type="button" className={chipClass(false)} onClick={() => update(() => { setSource("all"); setOutcome("all"); onPoolChange(null); })}>
                Clear filters
              </button>
            )}
          </div>
        )}
      </div>

      {receipts.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          {receipts.length < total && limit < 500 && (
            <button type="button" className={chipClass(false)} disabled={loading} onClick={() => setLimit((n) => Math.min(500, n + PAGE))}>
              {loading ? "Loading…" : "Load more"}
            </button>
          )}
          <span className="num text-[13px] text-muted">
            Showing {receipts.length} of {total.toLocaleString("en-US")}
            {receipts.length < total && limit >= 500 ? " · narrow the filters to see older receipts" : ""}
          </span>
        </div>
      )}

      <EvidenceDrawer receipt={selected} poolName={selected ? poolName(selected.poolAddress) : ""} onClose={() => setSelected(null)} />
    </div>
  );
}

/** One decision, up to four options: a hairline track with a filled step for the choice. Full width on phones. */
function Segmented<T extends string>({ label, options, value, onChange, fit }: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  fit?: boolean;
}) {
  return (
    <div className={clsx("flex gap-0.5 rounded-[10px] p-0.5 shadow-[inset_0_0_0_1px_var(--color-line-strong)]", fit ? "w-fit" : "w-full sm:w-fit")} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            "h-10 cursor-pointer rounded-[8px] px-2.5 text-[14px] font-[420] whitespace-nowrap transition-colors duration-300 ease-calm sm:h-9 sm:px-3.5",
            !fit && "flex-1 sm:flex-none",
            value === o.value ? "bg-glass text-ink" : "text-ink-soft hover:text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function groupByDay(receipts: Receipt[]) {
  const days = new Map<string, Receipt[]>();
  for (const receipt of receipts) {
    const day = isoDay(receipt.ts);
    days.set(day, [...(days.get(day) ?? []), receipt]);
  }
  return [...days];
}

function ReceiptRow({ receipt, poolName, onOpen }: { receipt: Receipt; poolName: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid w-full cursor-pointer grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 rounded-[8px] px-3 py-2.5 text-left transition-colors duration-150 hover:bg-line/40 focus-visible:-outline-offset-2 sm:px-4 lg:grid-cols-[92px_150px_minmax(0,1fr)_auto_104px]"
    >
      <span className="num flex items-baseline gap-2 text-[13px] text-muted lg:flex-col lg:gap-0">
        {utc(receipt.ts).slice(11, 16)} UTC
        {receipt.source === "runtime" && <span className="text-[12.5px] whitespace-nowrap text-lilac">Live · {receipt.mode}</span>}
      </span>
      <span className="num text-right text-[14px] text-ink lg:order-last">{usd(receipt.equityUsd)}</span>
      <span className="col-span-2 flex min-w-0 items-center gap-3 lg:col-span-1">
        <ActionBadge kind={receipt.action.kind} />
        <span className="truncate text-[14px] text-ink lg:hidden">{poolName}</span>
      </span>
      <span className="col-span-2 flex min-w-0 flex-col gap-0.5 lg:col-span-1">
        <span className="hidden truncate text-[15px] font-[480] text-ink lg:block">{poolName}</span>
        <span className="num text-[13.5px] leading-[1.4] text-ink-soft lg:truncate">{receiptSummary(receipt)}</span>
      </span>
      <span className={clsx("col-span-2 lg:col-span-1 lg:block lg:justify-self-end", !receipt.audit && "hidden")}>
        {receipt.audit && <OutcomeBadge audit={receipt.audit} />}
      </span>
    </button>
  );
}
