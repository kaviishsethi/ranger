"use client";

import clsx from "clsx";
import { Lock } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { binSpan, pct, price, usd, utc } from "@/lib/format";
import { ComparePoolsDialog } from "./compare-pools-dialog";
import { ArchCrest, FleuronDivider } from "./ornament";
import type { Overview, Position } from "./types";
import { ArrowAction, buttonClass, Disclosure, FigureLabel, Segmented, StatusDot, Tag, toneDot, type Tone } from "./ui";

type Session = Overview["marketSession"]["session"];

export const sessionMeta: Record<Session, { label: string; short: string; tone: Tone }> = {
  regular: { label: "NYSE open", short: "NYSE open", tone: "sage" },
  pre: { label: "Pre-market", short: "Pre-market", tone: "amber" },
  post: { label: "After hours", short: "After hours", tone: "amber" },
  closed_overnight: { label: "NYSE closed · Overnight", short: "Closed overnight", tone: "neutral" },
  closed_weekend: { label: "NYSE closed · Weekend", short: "Weekend close", tone: "amber" },
  closed_holiday: { label: "NYSE closed · Holiday", short: "Holiday close", tone: "amber" },
};

/** Status vocabulary, shared with the Receipts action labels (a danger exit and a park read the same in both views). */
export const statusMeta: Record<Position["status"], { label: string; tone: Tone; idle: string }> = {
  active: { label: "In range", tone: "sage", idle: "" },
  parked: { label: "Parked for close", tone: "amber", idle: "Parked in idle tokens until the Monday open settles." },
  exited: { label: "Danger exit", tone: "rose", idle: "Withdrawn on a danger signal; cooldown guards against thin\u00a0liquidity." },
  idle: { label: "Idle", tone: "neutral", idle: "No position open. Run check to evaluate an entry." },
  blocked: { label: "Entry blocked", tone: "hollow", idle: "Entry blocked by policy on the last check." },
  unchecked: { label: "Not checked yet", tone: "neutral", idle: "Run check to read this pool from mainnet." },
};

/** In range, out of range, or no spot mark to judge by: a missing price is never counted as either. */
type RangeState = "in" | "out" | "unpriced" | "none";

function rangeState(p: Position): RangeState {
  if (p.status !== "active" || p.lowerPrice === null || p.upperPrice === null) return "none";
  if (p.currentPrice === null) return "unpriced";
  return p.currentPrice >= p.lowerPrice && p.currentPrice <= p.upperPrice ? "in" : "out";
}

/**
 * What an operator should look at first, most urgent first: danger exits, then active ranges the price has left or
 * that have no spot mark to judge by, then blocked entries. Everything else ranks 3 and stays out of Attention.
 */
function attentionRank(p: Position) {
  if (p.status === "exited") return 0;
  const state = rangeState(p);
  if (state === "out" || state === "unpriced") return 1;
  if (p.status === "blocked") return 2;
  return 3;
}

const needsAttention = (p: Position) => attentionRank(p) < 3;

type Filter = "all" | "crypto" | "stocks" | "attention";

const filters: { value: Filter; label: string; short?: string; match: (p: Position) => boolean }[] = [
  { value: "all", label: "All", match: () => true },
  { value: "crypto", label: "Crypto", match: (p) => p.assetClass === "crypto" },
  { value: "stocks", label: "Tokenized stocks", short: "Stocks", match: (p) => p.assetClass === "tokenized_stock" },
  { value: "attention", label: "Attention", match: needsAttention },
];

const kindLabel = (p: Position) =>
  p.category === "dead" ? "Dead pool" : p.assetClass === "tokenized_stock" ? "Tokenized stock" : "Crypto";

/** Stock entries are held through the weekend or holiday gap (the engine's park rule), so say so instead of the generic idle line. */
function idleText(p: Position, session: Session) {
  const gap = session === "closed_weekend" || session === "closed_holiday";
  if (p.status === "idle" && p.assetClass === "tokenized_stock" && gap) {
    return "No position. Stock entries wait for the next NYSE open to settle.";
  }
  return statusMeta[p.status].idle;
}

export function PositionsView({ positions, updatedAt, session, etTime, running, onRunCheck, onOpenReceipts, onOpenScorecard }: {
  positions: Position[];
  /** When the last mainnet check wrote runtime state (ISO), or null before the first. */
  updatedAt: string | null;
  session: Session;
  etTime: string;
  running: boolean;
  onRunCheck: () => void;
  onOpenReceipts: (poolAddress: string) => void;
  onOpenScorecard: (poolAddress: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  // Bumped by "show": focus moves only after the heading has re-rendered with its new name.
  const [focusList, setFocusList] = useState(0);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const match = filters.find((f) => f.value === filter)!.match;
  // Exceptions first, most urgent first, then the tracked order: danger exits sit at the top, not at rows 8 and 9.
  const shown = positions.filter(match).sort((a, b) => attentionRank(a) - attentionRank(b));
  useEffect(() => {
    if (!focusList) return;
    listHeading.current?.focus({ preventScroll: true });
    listHeading.current?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [focusList]);

  function showAttention() {
    setFilter("attention");
    setFocusList((n) => n + 1);
  }

  return (
    <div className="flex flex-col gap-6 sm:gap-7">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 id="heading-positions" tabIndex={-1} className="m-0 scroll-mt-28 font-display text-[34px] leading-[1.05] font-semibold tracking-[-0.015em] text-ink outline-none sm:text-[38px]">
            Positions
          </h1>
          <p className="num m-0 text-[15px] text-ink-soft">
            Solana mainnet
          </p>
        </div>
        <ComparePoolsDialog />
      </div>

      {positions.some((p) => p.ts !== null)
        ? <Ledger positions={positions} updatedAt={updatedAt} session={session} etTime={etTime} onShowAttention={showAttention} />
        : <FirstCheck count={positions.length} running={running} onRunCheck={onRunCheck} />}

      <FleuronDivider className="mx-auto w-full max-w-[560px]" />

      <section aria-labelledby="positions-list" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="positions-list" ref={listHeading} tabIndex={-1} className="m-0 scroll-mt-28 font-display text-[24px] leading-[1.18] font-semibold tracking-[-0.01em] text-ink outline-none">
            {filter === "attention" ? "Needs attention" : filter === "all" ? "Every pool" : filters.find((f) => f.value === filter)!.label}
          </h2>
          <Segmented
            label="Filter pools"
            primary
            value={filter}
            onChange={setFilter}
            options={filters.map((f) => {
              const count = positions.filter(f.match).length;
              return {
                value: f.value,
                aria: `${f.label}, ${count}`,
                label: (
                  <>
                    {f.value === "attention" && count > 0 && <i aria-hidden className="size-[6px] rounded-full bg-coral" />}
                    {f.short ? <><span className="sm:hidden">{f.short}</span><span className="max-sm:hidden">{f.label}</span></> : f.label}
                    <span className="num font-normal opacity-80">{count}</span>
                  </>
                ),
              };
            })}
          />
        </div>

        <ul className="m-0 flex list-none flex-col overflow-hidden rounded-[6px] border border-line-strong bg-raised p-0">
          {shown.map((p, index) => (
            <li key={p.address} className={clsx(index > 0 && "border-t border-line")}>
              <PositionRow
                position={p}
                idle={idleText(p, session)}
                onOpenReceipts={onOpenReceipts}
                onOpenScorecard={onOpenScorecard}
              />
            </li>
          ))}
          {shown.length === 0 && (
            <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-[15px] text-ink-soft">
              {filter === "attention" ? "Nothing needs attention. Every active range holds its price." : "No pools in this group."}
              <ArrowAction onClick={() => setFilter("all")}>Show all pools</ArrowAction>
            </li>
          )}
        </ul>
        <Disclosure summary="How to read a range">
          <dl className="m-0 grid max-w-[76ch] grid-cols-1 gap-x-8 gap-y-2 text-[14px] leading-[1.5] text-ink-soft sm:grid-cols-[auto_1fr]">
            <dt className="font-semibold text-ink">Range band</dt>
            <dd className="m-0">The sage band is the price range the position holds; the copper diamond is the current price.</dd>
            <dt className="font-semibold text-ink">Half-width (±%)</dt>
            <dd className="m-0">How far each edge of the range sits from its centre price. Wider ranges rebalance less and earn less per dollar.</dd>
            <dt className="font-semibold text-ink">Bins</dt>
            <dd className="m-0">Meteora splits prices into small fixed steps called bins; the numbers are the first and last step the liquidity covers.</dd>
          </dl>
        </Disclosure>
      </section>
    </div>
  );
}

/** What the engine is doing to stock ranges in this session (see `stockRule` in the engine). */
const stockRuleSummary: Record<Session, string> = {
  regular: "Regular-session ranges",
  pre: "Off-hours widening active",
  post: "Off-hours widening active",
  closed_overnight: "Off-hours widening active",
  closed_weekend: "Weekend gap park active",
  closed_holiday: "Holiday gap park active",
};

/** Before any mainnet check there is nothing to total: the plate asks for the first check instead. */
function FirstCheck({ count, running, onRunCheck }: { count: number; running: boolean; onRunCheck: () => void }) {
  return (
    <section aria-labelledby="first-check" className="plate-framed mt-3 px-1.5 py-1.5">
      <ArchCrest />
      <div className="relative flex flex-col items-start gap-3 px-3.5 pt-6 pb-5 sm:px-7 sm:pt-7 sm:pb-6">
        <FigureLabel>Mainnet coverage · 0 / {count}</FigureLabel>
        <h2 id="first-check" className="m-0 font-display text-[26px] leading-[1.15] font-semibold tracking-[-0.01em] text-ink sm:text-[28px]">
          No pool has been checked yet
        </h2>
        <p className="m-0 max-w-[60ch] text-[15px] leading-[1.55] text-ink-soft">
          A live check reads every tracked pool from Solana mainnet, decides each range, and writes a receipt with the
          evidence and the unsigned transactions behind it.
        </p>
        <button
          type="button"
          className={clsx(buttonClass.secondary, "mt-1")}
          onClick={onRunCheck}
          disabled={running}
          aria-busy={running || undefined}
          data-pending={running || undefined}
        >
          {running ? "Checking…" : "Run live check"}
        </button>
      </div>
    </section>
  );
}

/**
 * Three answers in two seconds, weighted: capital at work leads (with the one triage action), then the tokenized
 * equities under the session rule, then how much of the mainnet set the last check covered. The session itself lives
 * once, in the masthead; below the width where the masthead shows it, the equities cell carries it instead.
 */
function Ledger({ positions, updatedAt, session, etTime, onShowAttention }: {
  positions: Position[];
  updatedAt: string | null;
  session: Session;
  etTime: string;
  onShowAttention: () => void;
}) {
  const active = positions.filter((p) => p.status === "active");
  const deployed = active.reduce((sum, p) => sum + (p.deployedUsd ?? 0), 0);
  const states = active.map(rangeState);
  const inRange = states.filter((s) => s === "in").length;
  const unpriced = states.filter((s) => s === "unpriced").length;
  // The denominator is every active range that has both bounds and a spot mark: only those can be in or out.
  const eligible = states.filter((s) => s === "in" || s === "out").length;
  const attention = positions.filter(needsAttention);
  const exits = attention.filter((p) => p.status === "exited").length;
  const stocks = positions.filter((p) => p.assetClass === "tokenized_stock");
  const stocksActive = stocks.filter((p) => p.status === "active").length;
  const stocksParked = stocks.filter((p) => p.status === "parked").length;
  const checked = positions.filter((p) => p.ts !== null).length;
  const sessionInfo = sessionMeta[session];

  return (
    <section aria-label="Portfolio summary" className="plate-framed mt-3 px-1.5 py-1.5">
      <ArchCrest />
      <div className="relative grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr]">
        <div className="flex min-w-0 flex-col gap-2 border-b border-line px-3.5 pt-5 pb-4 sm:col-span-2 sm:px-7 sm:pt-6 sm:pb-5 lg:col-span-1 lg:border-r lg:border-b-0">
          <FigureLabel>Capital deployed</FigureLabel>
          <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
            <span className="num font-serif text-[34px] leading-[1.05] font-medium tracking-[-0.015em] text-ink sm:text-[36px]">
              {usd(deployed, { whole: true })}
            </span>
            <span className="num text-[14.5px] text-ink-soft">
              {eligible === 0 ? "no priced active range" : (
                <>
                  <span className="font-semibold text-ink">{inRange} / {eligible}</span> priced active in range ·{" "}
                  {Math.round((100 * inRange) / eligible)}%
                </>
              )}
            </span>
          </div>
          <div className="flex flex-col text-[13.5px] leading-[1.4] text-ink-soft">
            {unpriced > 0 && <span className="font-semibold text-amber">Unpriced ({unpriced}) · no spot mark yet</span>}
            {attention.length ? (
              <ArrowAction tone="rose" onClick={onShowAttention} className="mt-1 w-fit rounded-[6px] border border-[#e2bdb3] bg-rose-wash px-3.5 text-[15px]">
                {exits === attention.length
                  ? `${exits} danger exit${exits === 1 ? "" : "s"} · show`
                  : `${attention.length} need${attention.length === 1 ? "s" : ""} attention · show`}
              </ArrowAction>
            ) : <span className="py-3">Nothing needs attention</span>}
          </div>
        </div>
        <Cell
          label="Tokenized equities"
          className="border-b border-line sm:border-r sm:border-b-0"
          value={
            <>
              {stocksActive} <span className="text-ink-soft">of {stocks.length}</span>
              <span className="block font-sans text-[14px] font-semibold tracking-normal text-ink-soft">stock pools active</span>
            </>
          }
          sub={
            <span className="num flex flex-col">
              <span className="inline-flex items-center gap-2">
                <i aria-hidden className={clsx("size-[6px] shrink-0 rounded-full", toneDot[sessionInfo.tone])} />
                {stockRuleSummary[session]}{stocksParked ? ` · ${stocksParked} parked` : ""}
              </span>
              <span className="xl:hidden">{sessionInfo.short} · {etTime.replace(/ E[SD]T$/, " ET")}</span>
            </span>
          }
        />
        <Cell
          label="Mainnet coverage"
          value={<>{checked} <span className="text-ink-soft">/ {positions.length}</span></>}
          sub={
            <span className="num flex flex-col">
              <span>live pools checked</span>
              {updatedAt && <span>Last check {utc(Date.parse(updatedAt) / 1000)}</span>}
            </span>
          }
        />
      </div>
    </section>
  );
}

function Cell({ label, value, sub, className }: { label: string; value: ReactNode; sub: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex min-w-0 flex-col gap-1.5 px-3.5 py-4 sm:px-6 sm:pt-6 sm:pb-5", className)}>
      <FigureLabel>{label}</FigureLabel>
      <div className="num font-serif text-[23px] leading-[1.15] font-medium tracking-[-0.01em] text-ink sm:text-[28px]">{value}</div>
      <div className="text-[13.5px] leading-[1.4] text-ink-soft">{sub}</div>
    </div>
  );
}

function PositionRow({ position: p, idle, onOpenReceipts, onOpenScorecard }: {
  position: Position;
  idle: string;
  onOpenReceipts: (pool: string) => void;
  onOpenScorecard: (pool: string) => void;
}) {
  const meta = statusMeta[p.status];
  const quote = p.tokenY.symbol;
  const stock = p.assetClass === "tokenized_stock";
  const state = rangeState(p);
  const flagged = needsAttention(p);
  const status = state === "out" ? { label: "Out of range", tone: "amber" as Tone }
    : state === "unpriced" ? { label: "Unpriced", tone: "neutral" as Tone }
    : meta;

  return (
    <div
      className={clsx(
        "grid grid-cols-1 gap-3 px-4 py-4 transition-colors duration-150 sm:px-5 lg:grid-cols-[minmax(210px,1fr)_minmax(250px,1.35fr)_minmax(200px,0.95fr)_104px] lg:items-center lg:gap-7",
        flagged ? "bg-rose-wash/45" : "hover:bg-wash",
      )}
    >
      {/* Identity */}
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 lg:justify-start">
          <span className="font-display text-[21px] leading-[1.15] font-semibold text-ink">{p.name}</span>
          <StatusDot tone={status.tone} colored={status.tone !== "neutral" && status.tone !== "hollow"}>{status.label}</StatusDot>
        </div>
        <p className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13.5px] text-ink-soft">
          <span>{p.liquidityEventsSupported ? "DLMM Pro · live events" : "Classic pool"}</span>
          <span aria-hidden className="text-muted">·</span>
          <span>{kindLabel(p)}</span>
          {p.strategyProfile && (
            <>
              <Tag tone="sage">Verified profile</Tag>
              <span className="text-[12.5px] text-muted">{p.strategyProfile.title}</span>
            </>
          )}
          {p.complianceMode === "paused" && (
            <span className="inline-flex items-center gap-1 text-amber" title="Tokenized-stock transaction proposals are off in Policy.">
              <span aria-hidden className="text-muted">·</span>
              <Lock aria-hidden className="size-3" />
              Stock proposals paused
            </span>
          )}
        </p>
      </div>

      {/* Range caliper, or the plain reason there is none */}
      {state === "none" ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 max-w-[52ch] text-[14px] leading-[1.45] text-ink">{idle || "No range held."}</p>
          {p.status === "exited" && (
            <div className="flex flex-wrap gap-4">
              <ArrowAction onClick={() => onOpenReceipts(p.address)} label={`Receipts for ${p.name}`}>Receipts</ArrowAction>
              <ArrowAction onClick={() => onOpenScorecard(p.address)} label={`Scorecard for ${p.name}`}>Scorecard</ArrowAction>
            </div>
          )}
        </div>
      ) : (
        <CaliperRail position={p} />
      )}

      {/* Figures; an unchecked pool has none yet, so it says so once instead of a column of dashes. */}
      <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[14px] lg:grid-cols-1 lg:gap-y-1">
        {p.ts === null ? (
          <Figure label="Data as of"><span className="text-ink-soft">Not checked yet</span></Figure>
        ) : (
          <>
            <Figure label="Price">
              {p.currentPrice === null ? <span className="text-ink-soft">Unpriced</span> : (
                <>
                  {price(p.currentPrice)} <span className="text-muted">{quote}</span>
                  {quote !== "USDC" && p.usdClose !== null && <span className="text-muted"> · {usd(p.usdClose)}</span>}
                </>
              )}
            </Figure>
            {p.halfWidthPct !== null && <Figure label="Half-width">±{p.halfWidthPct.toFixed(1)}%</Figure>}
            {stock && (
              <Figure label={`vs ${p.equityTicker ?? "NYSE"} close`}>
                {p.stockSpreadPct === null ? <span className="text-ink-soft">No reference</span> : (
                  <>
                    {pct(p.stockSpreadPct, { signed: true })}
                    {p.lastRegularCloseUsd !== null && <span className="text-muted"> · {usd(p.lastRegularCloseUsd)}</span>}
                  </>
                )}
              </Figure>
            )}
            <Figure label="Data as of"><span className="text-ink-soft">{utc(p.ts)}</span></Figure>
          </>
        )}
      </dl>

      {p.status !== "exited" ? (
        <ArrowAction onClick={() => onOpenReceipts(p.address)} label={`Receipts for ${p.name}`} className="justify-self-start lg:justify-self-end">
          Receipts
        </ArrowAction>
      ) : <span className="max-lg:hidden" />}
    </div>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 lg:flex-row lg:items-baseline lg:justify-between lg:gap-3">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className="num m-0 break-words text-ink lg:text-right">{children}</dd>
    </div>
  );
}

/**
 * Engraved caliper: the held band [lowerPrice, upperPrice] as a sage corridor between sage tick caps on a brass rail,
 * and a copper diamond needle at the spot price. The rail is scaled around the band so the needle always lands on it.
 */
function CaliperRail({ position: p }: { position: Position }) {
  const lo = p.lowerPrice!;
  const hi = p.upperPrice!;
  const now = p.currentPrice;
  const min = Math.min(lo, now ?? lo);
  const max = Math.max(hi, now ?? hi);
  const pad = (max - min) * 0.2 || max * 0.05;
  const start = min - pad;
  const span = max + pad - start;
  const at = (value: number) => `${(100 * (value - start)) / span}%`;
  const inRange = now !== null && now >= lo && now <= hi;
  const nearLower = now !== null && now - lo <= hi - now;
  const distance = p.distanceToEdgePct;
  const quote = p.tokenY.symbol;

  return (
    <div className="flex flex-col gap-1.5">
      <div
        className="relative h-[26px]"
        role="img"
        aria-label={`Range ${price(lo)} to ${price(hi)} ${quote}; ${now === null ? "no spot price yet" : `price ${price(now)} is ${inRange ? "inside" : "outside"} the range`}.`}
      >
        {/* #8c7248 rail on ivory: 4.2:1. */}
        <div className="absolute inset-x-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full bg-track" />
        <div
          className="absolute top-1/2 h-2 -translate-y-1/2 rounded-[4px] border border-sage-edge bg-sage-fill"
          style={{ left: at(lo), width: `calc(${at(hi)} - ${at(lo)})` }}
        />
        <div className="absolute top-[4px] h-[18px] w-[1.5px] -translate-x-1/2 bg-green" style={{ left: at(lo) }} />
        <div className="absolute top-[4px] h-[18px] w-[1.5px] -translate-x-1/2 bg-green" style={{ left: at(hi) }} />
        {now !== null && (
          <div
            className="absolute top-1/2 size-[11px] -translate-x-1/2 -translate-y-1/2 rotate-45 border-[1.5px] border-raised bg-accent"
            style={{ left: at(now) }}
          />
        )}
      </div>
      <div className="num flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[13px]">
        <span className="font-mono text-[12.5px] text-ink-soft">
          {price(lo)} to {price(hi)} <span className="text-muted">{quote}</span>
        </span>
        <span className={clsx("font-semibold", now === null ? "text-ink-soft" : inRange ? "text-green" : "text-amber")}>
          {now === null ? "Unpriced" : distance === null ? null : inRange
            ? `${pct(distance, { digits: 1 })} headroom to ${nearLower ? "lower" : "upper"}`
            : `${pct(Math.abs(distance), { digits: 1 })} ${now < lo ? "below" : "above"} range`}
        </span>
      </div>
      {p.lowerBinId !== null && p.upperBinId !== null && (
        <span className="num font-mono text-[12px] text-muted">Bins {binSpan(p.lowerBinId, p.upperBinId)}</span>
      )}
    </div>
  );
}
