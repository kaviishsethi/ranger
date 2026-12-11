"use client";

import clsx from "clsx";
import { RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isoDay, usd, utc } from "@/lib/format";
import { EvidenceDrawer } from "./evidence-drawer";
import { ActionBadge, receiptKind, receiptSummary } from "./receipt-meta";
import { LedgerCrest } from "./ornament";
import { markOpener } from "./slide-over";
import type { Position, Receipt, ReceiptsPayload } from "./types";
import { buttonClass, fetchJson, Segmented, SelectChevron, selectClass } from "./ui";

// The list is the live mainnet ledger only. Backtest receipts open one at a time, from the Scorecard's audit lists;
// their post-hoc audit verdicts exist only for the backtest, so the live list has no audit filter.
type Outcome = "all" | "danger" | "market_hours";

const outcomes: { value: Outcome; label: string }[] = [
  { value: "all", label: "All" },
  { value: "danger", label: "Danger exits" },
  { value: "market_hours", label: "Market hours" },
];

const PAGE = 50;

interface Filters { outcome: Outcome; pool: string | null; limit: number }

function toQuery({ outcome, pool, limit }: Filters) {
  const query = new URLSearchParams({ source: "runtime", outcome, limit: String(limit) });
  if (pool) query.set("pool", pool);
  return query.toString();
}

/** "Danger exits · SOL / USDC": the filter that produced a set of rows, in the bar's own words. */
function describe(filters: Filters, poolName: (address: string) => string) {
  return [
    filters.outcome === "all" ? "All outcomes" : outcomes.find((o) => o.value === filters.outcome)!.label,
    filters.pool ? poolName(filters.pool) : "All pools",
  ].join(" · ");
}

const matching = (count: number) => `${count.toLocaleString("en-US")} matching`;

/** Pool choices grouped the way an operator thinks of them: live crypto venues, tokenized equities, exited pools. */
function poolGroups(pools: Position[]) {
  return [
    { label: "Crypto venues", pools: pools.filter((p) => p.status !== "exited" && p.assetClass === "crypto") },
    { label: "Tokenized equities", pools: pools.filter((p) => p.status !== "exited" && p.assetClass === "tokenized_stock") },
    { label: "Exited pools", pools: pools.filter((p) => p.status === "exited") },
  ].filter((group) => group.pools.length > 0);
}

export function ReceiptsView({
  initial, pools, pool, receiptId, receiptSource, active, onPoolChange, onOpenReceipt, onCloseReceipt, refreshGen, onRefreshSettled,
  refreshFailedAbove, running, onRunCheck,
}: {
  initial: ReceiptsPayload;
  pools: Position[];
  pool: string | null;
  /**
   * The receipt named in the URL. The URL owns the Evidence drawer: it is open exactly when this view is showing and
   * this id has loaded, so Back closes it and Forward reopens it.
   */
  receiptId: string | null;
  receiptSource?: Receipt["source"];
  active: boolean;
  onPoolChange: (pool: string | null) => void;
  /** Opens a receipt as a new history entry. */
  onOpenReceipt: (receiptId: string, source: Receipt["source"]) => void;
  /** Closes the drawer: back through the entry it opened, or by replacing a deep link. */
  onCloseReceipt: (source?: Receipt["source"]) => void;
  /**
   * The dashboard's refresh generation. A new one invalidates any rows still loading for an older generation at once
   * (the request is aborted and its answer can no longer land) and reloads the rows.
   */
  refreshGen: number;
  /** Called once the rows for a generation have loaded (error null) or failed, so the dashboard knows when it is idle. */
  onRefreshSettled: (refreshGen: number, error: string | null) => void;
  /** The dashboard banner already reports this generation's failure (with Retry), so this view does not repeat it. */
  refreshFailedAbove: boolean;
  running: boolean;
  onRunCheck: () => void;
}) {
  const refreshKey = refreshGen;
  const [outcome, setOutcome] = useState<Outcome>("all");
  const [limit, setLimit] = useState(PAGE);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<Receipt | null>(null);
  // A lookup error belongs to the receipt id it was for; it is shown only while that id is still the one in the URL.
  const [linkError, setLinkError] = useState<{ id: string; message: string; retry: boolean } | null>(null);
  const [linkRetry, setLinkRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  const filters: Filters = { outcome, pool, limit };
  const query = toQuery(filters);
  const key = `${query}#${refreshKey}#${retry}`;
  // The rows on screen and the filters that produced them travel together, so retained rows are never mislabelled.
  // `initial` was rendered on the server for the deep-linked pool (or all pools), with default filters.
  const [shownSet, setShownSet] = useState<{ key: string; filters: Filters; payload: ReceiptsPayload }>(() => {
    const first: Filters = { outcome: "all", pool, limit: PAGE };
    return { key: `${toQuery(first)}#${refreshKey}#0`, filters: first, payload: initial };
  });
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  // Generation guards on top of the aborts: a response may only land if it answers the newest request. Every change
  // advances the generation, even a return to rows already on screen (A → B → back to A), so a late B never lands.
  const generation = useRef(0);
  const receiptGeneration = useRef(0);

  useEffect(() => {
    const id = ++generation.current;
    if (shownSet.key === key) {
      onRefreshSettled(refreshKey, null);
      return;
    }
    const controller = new AbortController();
    const requested = { outcome, pool, limit };
    const current = () => !controller.signal.aborted && id === generation.current;
    fetchJson<ReceiptsPayload>(`/api/receipts?${query}`, { signal: controller.signal }).then(
      (payload) => {
        if (!current()) return;
        setShownSet({ key, filters: requested, payload });
        setFailure(null);
        onRefreshSettled(refreshKey, null);
      },
      (error: Error) => {
        if (!current()) return;
        setFailure({ key, message: error.message });
        onRefreshSettled(refreshKey, error.message);
      },
    );
    return () => controller.abort();
    // `query` and `key` carry every filter; the effect reruns exactly when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // What is on screen right now, for answers that arrive later than the render that asked.
  const now = useRef({ active, receiptId, receiptSource });
  useEffect(() => {
    now.current = { active, receiptId, receiptSource };
  });

  // Load the receipt named in the URL, only while Receipts is the view showing. One read by id: leaving the view,
  // Back, or a new id aborts it, and an answer lands only if Receipts is still showing that same id, so a slow read
  // never pulls the operator back here from another view.
  useEffect(() => {
    const id = ++receiptGeneration.current;
    if (!active || !receiptId || (selected?.id === receiptId && (!receiptSource || selected.source === receiptSource))) return;
    const requested = receiptId;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && id === receiptGeneration.current &&
      now.current.active && now.current.receiptId === requested && now.current.receiptSource === receiptSource;
    // Bookmarks created before receipt sources were in the URL can refer to either ledger.
    const params = new URLSearchParams({ id: requested, source: receiptSource ?? "all", limit: "1" });
    fetchJson<ReceiptsPayload>(`/api/receipts?${params}`, { signal: controller.signal }).then(
      ({ receipts }) => {
        if (!current()) return;
        if (receipts[0]) {
          setLinkError(null);
          markOpener(heading.current);
          setSelected(receipts[0]);
        } else {
          setLinkError({ id: requested, message: "That receipt is no longer in the ledger. It may predate the current backtest snapshot.", retry: false });
        }
      },
      (error: Error) => {
        if (current()) setLinkError({ id: requested, message: `Couldn’t open that receipt. ${error.message}`, retry: true });
      },
    );
    return () => controller.abort();
    // A new id in the URL, Retry, or this view becoming active triggers a read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptId, receiptSource, linkRetry, active]);

  const failed = failure?.key === key ? failure.message : null;
  const loading = shownSet.key !== key && !failed;
  const stale = shownSet.key !== key;
  const { receipts, total } = shownSet.payload;
  const nameOf = new Map(pools.map((p) => [p.address, p.name]));
  const poolName = (address: string) => nameOf.get(address) ?? address.slice(0, 8);
  const days = groupByDay(receipts);
  const priorLabel = describe(shownSet.filters, poolName);
  const shownFilters = shownSet.filters;
  const narrowed = shownFilters.outcome !== "all" || shownFilters.pool !== null;
  const drawerReceipt = active && receiptId !== null && selected?.id === receiptId &&
    (!receiptSource || selected.source === receiptSource) ? selected : null;
  const lookupError = linkError && linkError.id === receiptId ? linkError : null;

  function update(change: () => void) {
    change();
    setLimit(PAGE);
  }

  function open(receipt: Receipt, opener: HTMLElement) {
    markOpener(opener);
    setLinkError(null);
    setSelected(receipt);
    onOpenReceipt(receipt.id, receipt.source);
  }

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <div className="flex flex-col gap-1">
        <h1 id="heading-receipts" ref={heading} tabIndex={-1} className="m-0 scroll-mt-28 font-display text-[34px] leading-[1.05] font-semibold tracking-[-0.015em] text-ink outline-none sm:text-[38px]">
          Receipts
        </h1>
        <p className="num m-0 text-[15px] text-ink-soft">
          Every mainnet check with the data that drove it · {stale ? `${matching(total)} for ${priorLabel}` : matching(total)}
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:flex-wrap lg:items-center">
          <label className="relative w-full lg:w-auto">
            <span className="sr-only">Pool</span>
            <select
              data-primary-filter=""
              value={pool ?? ""}
              onChange={(event) => update(() => onPoolChange(event.target.value || null))}
              className={clsx(selectClass, "w-full lg:w-[240px]")}
            >
              <option value="">All pools</option>
              {poolGroups(pools).map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.pools.map((p) => <option key={p.address} value={p.address}>{p.name}</option>)}
                </optgroup>
              ))}
            </select>
            <SelectChevron />
          </label>
          <Segmented label="Outcome" options={outcomes} value={outcome} onChange={(value) => update(() => setOutcome(value))} />
        </div>
      </div>

      <div className="flex flex-col gap-2 empty:hidden" aria-live="polite">
        {lookupError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#e2bdb3] bg-rose-wash px-4 py-3">
            <p className="m-0 min-w-0 text-[14.5px] leading-[1.45] text-ink">{lookupError.message}</p>
            <div className="flex gap-2">
              {lookupError.retry && (
                <button type="button" className={clsx(buttonClass.secondary, "gap-1.5")} onClick={() => setLinkRetry((n) => n + 1)}>
                  <RotateCw aria-hidden className="size-3.5" />
                  Retry
                </button>
              )}
              <button type="button" className={buttonClass.secondary} onClick={() => onCloseReceipt()}>Dismiss</button>
            </div>
          </div>
        )}
        {failed && !refreshFailedAbove && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#e2bdb3] bg-rose-wash px-4 py-3">
            <p className="m-0 min-w-0 text-[14.5px] leading-[1.45] text-ink">
              <span className="font-semibold">Couldn’t load {describe(filters, poolName)}.</span>{" "}
              <span className="text-ink-soft">{failed} Still showing {matching(total)} for {priorLabel}.</span>
            </p>
            <button type="button" className={clsx(buttonClass.secondary, "gap-1.5")} onClick={() => setRetry((n) => n + 1)}>
              <RotateCw aria-hidden className="size-3.5" />
              Retry
            </button>
          </div>
        )}
        {loading && (
          <p className="m-0 text-[13.5px] text-ink-soft" role="status">
            Loading {describe(filters, poolName)}… Still showing {matching(total)} for {priorLabel}.
          </p>
        )}
      </div>

      <div className="relative flex flex-col gap-6" aria-busy={loading}>
        {/* Rows stay fully readable while a filter loads; progress is a hairline above them. */}
        {loading && <div className="progress-line absolute inset-x-0 -top-3" role="progressbar" aria-label="Loading receipts" />}
        {days.length > 0 && (
          <div className="plate-framed mt-4 px-1.5 pt-6 pb-1.5">
            <LedgerCrest />
            <div className="relative overflow-hidden border-t border-line-strong">
              {days.map(([day, list], dayIndex) => (
                <section key={day} aria-labelledby={`day-${day}`} className={clsx(dayIndex > 0 && "border-t border-line-strong")}>
                  <h2 id={`day-${day}`} className="num m-0 flex items-center gap-3 bg-ground/70 px-4 py-2 font-mono text-[12.5px] font-medium text-ink-soft sm:px-5">
                    {day}
                    <span className="text-muted">· {list.length} {list.length === 1 ? "receipt" : "receipts"}</span>
                  </h2>
                  <ol className="m-0 flex list-none flex-col p-0">
                    {list.map((receipt) => (
                      <li key={`${receipt.source}:${receipt.id}`} className="border-t border-line">
                        <ReceiptRow receipt={receipt} poolName={poolName(receipt.poolAddress)} onOpen={(el) => open(receipt, el)} />
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          </div>
        )}
        {receipts.length === 0 && !loading && !failed && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-line-strong bg-raised px-5 py-5 text-[15px] text-ink-soft">
            {narrowed ? "No receipts match these filters." : "No mainnet receipts yet. Each live check writes one per pool."}
            {narrowed ? (
              <button type="button" className={buttonClass.secondary} onClick={() => update(() => { setOutcome("all"); onPoolChange(null); })}>
                Clear filters
              </button>
            ) : (
              <button
                type="button"
                className={buttonClass.secondary}
                onClick={onRunCheck}
                disabled={running}
                aria-busy={running || undefined}
                data-pending={running || undefined}
              >
                {running ? "Checking…" : "Run check"}
              </button>
            )}
          </div>
        )}
      </div>

      {receipts.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          {receipts.length < total && limit < 500 && (
            <button
              type="button"
              className={buttonClass.secondary}
              disabled={loading}
              onClick={() => setLimit((n) => Math.min(500, n + PAGE))}
            >
              {loading ? "Loading…" : "Load more"}
            </button>
          )}
          <span className="num text-[13.5px] text-muted">
            Showing {receipts.length} of {total.toLocaleString("en-US")}
            {receipts.length < total && limit >= 500 ? " · narrow the filters to see older receipts" : ""}
          </span>
        </div>
      )}

      <EvidenceDrawer
        receipt={drawerReceipt}
        poolName={selected ? poolName(selected.poolAddress) : ""}
        fallbackFocus={heading}
        onClose={onCloseReceipt}
      />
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

function ReceiptRow({ receipt, poolName, onOpen }: { receipt: Receipt; poolName: string; onOpen: (opener: HTMLElement) => void }) {
  return (
    <button
      type="button"
      onClick={(event) => onOpen(event.currentTarget)}
      className="grid w-full cursor-pointer grid-cols-[1fr_auto] items-start gap-x-4 gap-y-1.5 px-4 py-3 text-left transition-colors duration-150 hover:bg-wash focus-visible:-outline-offset-2 sm:px-5 lg:grid-cols-[132px_148px_minmax(0,1fr)_112px] lg:items-center"
    >
      <span className="num flex flex-wrap items-baseline gap-x-2 font-mono text-[12.5px] text-muted lg:flex-col lg:gap-0.5">
        <span className="whitespace-nowrap">{utc(receipt.ts).slice(11, 16)} UTC</span>
        <span className="font-sans text-[12.5px] font-semibold whitespace-nowrap text-accent">{receiptKind(receipt)}</span>
      </span>
      <span className="num text-right font-serif text-[15.5px] font-medium text-ink lg:order-last">{usd(receipt.equityUsd)}</span>
      <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 lg:col-span-1">
        <ActionBadge kind={receipt.action.kind} />
        <span className="text-[14.5px] font-semibold text-ink lg:hidden">{poolName}</span>
      </span>
      <span className="col-span-2 flex min-w-0 flex-col gap-0.5 lg:col-span-1">
        <span className="hidden font-display text-[18px] leading-[1.2] font-semibold text-ink lg:block">{poolName}</span>
        <span className="num text-[14px] leading-[1.45] text-ink-soft">{receiptSummary(receipt)}</span>
      </span>
    </button>
  );
}
