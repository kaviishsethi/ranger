"use client";

import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isoDay, usd, utc } from "@/lib/format";
import { EvidenceDrawer } from "./evidence-drawer";
import { actionMeta, OutcomeBadge } from "./receipt-meta";
import type { Position, Receipt, ReceiptsPayload } from "./types";
import { chipClass, fetchJson, StatusPill } from "./ui";

type Source = "all" | "runtime" | "replay";
type Outcome = "all" | "danger" | "market_hours" | "wins" | "mistakes";

const sources: { value: Source; label: string }[] = [
  { value: "all", label: "All" },
  { value: "runtime", label: "Live checks" },
  { value: "replay", label: "Replay" },
];

const outcomes: { value: Outcome; label: string }[] = [
  { value: "all", label: "All" },
  { value: "danger", label: "Danger exits" },
  { value: "market_hours", label: "Market hours" },
  { value: "wins", label: "Wins" },
  { value: "mistakes", label: "Mistakes & false exits" },
];

const PAGE = 50;

export function ReceiptsView({ initial, pools, pool, onPoolChange, refreshKey }: {
  initial: ReceiptsPayload;
  pools: Position[];
  pool: string | null;
  onPoolChange: (pool: string | null) => void;
  refreshKey: number;
}) {
  const [source, setSource] = useState<Source>("all");
  const [outcome, setOutcome] = useState<Outcome>("all");
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<Receipt | null>(null);

  const query = new URLSearchParams({ source, outcome, limit: String(limit) });
  if (pool) query.set("pool", pool);
  const key = `${query}#${refreshKey}`;
  const firstKey = useRef(key);
  const [result, setResult] = useState<{ key: string; payload: ReceiptsPayload; error: string | null }>({
    key, payload: initial, error: null,
  });

  useEffect(() => {
    if (firstKey.current === key) return;
    firstKey.current = "";
    const controller = new AbortController();
    const url = `/api/receipts?${key.split("#")[0]}`;
    fetchJson<ReceiptsPayload>(url, { signal: controller.signal }).then(
      (payload) => setResult({ key, payload, error: null }),
      (error: Error) => {
        if (!controller.signal.aborted) setResult((prev) => ({ key, payload: prev.payload, error: error.message }));
      },
    );
    return () => controller.abort();
  }, [key]);

  const loading = result.key !== key;
  const { receipts, total } = result.payload;
  const poolName = new Map(pools.map((p) => [p.address, p.name]));
  const days = groupByDay(receipts);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-[24px] leading-[1.2] font-[480] tracking-[0.02em] text-ink">Receipts</h1>
        <p className="num text-[15px] text-ink-soft">
          Every action with the data that drove it. {total.toLocaleString("en-US")} match
          {loading && <span className="text-muted"> · loading…</span>}
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-full p-1 shadow-[inset_0_0_0_1px_var(--color-line)]" role="group" aria-label="Receipt source">
            {sources.map((s) => (
              <button
                key={s.value}
                type="button"
                aria-pressed={source === s.value}
                onClick={() => { setSource(s.value); setLimit(PAGE); }}
                className={clsx(
                  "h-9 cursor-pointer rounded-full px-4 text-[14px] font-[420] transition-colors duration-300 ease-calm max-sm:h-10",
                  source === s.value ? "bg-glass text-ink" : "text-ink-soft hover:text-ink",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
          <label className="relative">
            <span className="sr-only">Pool</span>
            <select
              value={pool ?? ""}
              onChange={(event) => { onPoolChange(event.target.value || null); setLimit(PAGE); }}
              className="h-11 cursor-pointer appearance-none rounded-full bg-glass pr-10 pl-4 text-[14px] font-[420] text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] transition-colors duration-300 ease-calm outline-none hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-lilac sm:h-10"
            >
              <option value="">All pools</option>
              {pools.map((p) => <option key={p.address} value={p.address}>{p.name}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-4 size-4 -translate-y-1/2 text-ink-soft" />
          </label>
        </div>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label="Outcome">
          {outcomes.map((o) => (
            <button key={o.value} type="button" aria-pressed={outcome === o.value} className={chipClass(outcome === o.value)} onClick={() => { setOutcome(o.value); setLimit(PAGE); }}>
              {o.label}
            </button>
          ))}
        </div>
        {(outcome === "wins" || outcome === "mistakes") && (
          <p className="text-[13px] text-muted">
            Judged against keeping the previous position for 24 h, or until Monday’s open + 30 min for weekend parks.
          </p>
        )}
      </div>

      {result.error && <p className="text-[14px] text-coral" role="alert">{result.error}</p>}

      <div className={clsx("flex flex-col gap-6 transition-opacity duration-300", loading && "opacity-60")} aria-busy={loading}>
        {days.map(([day, list]) => (
          <section key={day} aria-label={day}>
            <h2 className="num mb-2 font-mono text-[12px] tracking-[0.02em] text-muted">{day}</h2>
            <ol className="relative flex flex-col rounded-[12px] bg-panel p-1.5 shadow-[inset_0_0_0_1px_var(--color-line)]">
              {list.map((receipt, index) => (
                <li key={`${receipt.source}:${receipt.id}`} className={clsx(index > 0 && "border-t border-line")}>
                  <ReceiptRow receipt={receipt} poolName={poolName.get(receipt.poolAddress) ?? receipt.poolAddress.slice(0, 8)} onOpen={() => setSelected(receipt)} />
                </li>
              ))}
            </ol>
          </section>
        ))}
        {receipts.length === 0 && !loading && (
          <p className="rounded-[12px] bg-panel px-5 py-6 text-[15px] text-muted shadow-[inset_0_0_0_1px_var(--color-line)]">
            {source === "runtime" ? "No live checks yet. Run check writes the first receipts." : "No receipts match these filters."}
          </p>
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

      <EvidenceDrawer receipt={selected} poolName={selected ? poolName.get(selected.poolAddress) ?? "" : ""} onClose={() => setSelected(null)} />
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
  const meta = actionMeta[receipt.action.kind];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid w-full cursor-pointer grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 rounded-[8px] px-3 py-3 text-left transition-colors duration-150 hover:bg-line/40 focus-visible:-outline-offset-2 sm:px-4 lg:grid-cols-[128px_150px_minmax(0,1fr)_auto_110px]"
    >
      <span className="num font-mono text-[12.5px] text-muted lg:order-none">
        {utc(receipt.ts).slice(11)}
        {receipt.source === "runtime" && <span className="ml-2 whitespace-nowrap text-lilac lg:ml-0 lg:block">live · {receipt.mode}</span>}
      </span>
      <span className="num text-right text-[14px] text-ink lg:order-last">{usd(receipt.equityUsd)}</span>
      <span className="col-span-2 flex items-center gap-2 lg:col-span-1">
        <StatusPill tone={meta.tone} className="font-mono text-[12px]">{meta.label}</StatusPill>
        <span className="truncate text-[14px] text-ink lg:hidden">{poolName}</span>
      </span>
      <span className="col-span-2 flex min-w-0 flex-col gap-0.5 lg:col-span-1">
        <span className="hidden truncate text-[15px] font-[480] text-ink lg:block">{poolName}</span>
        <span className="line-clamp-2 text-[14px] leading-[1.4] text-ink-soft lg:line-clamp-1">{receipt.reason}</span>
      </span>
      <span className={clsx("col-span-2 lg:col-span-1 lg:block lg:justify-self-end", !receipt.audit && "hidden")}>
        {receipt.audit && <OutcomeBadge audit={receipt.audit} />}
      </span>
    </button>
  );
}
