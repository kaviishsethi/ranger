"use client";

import clsx from "clsx";
import { ArrowRight, Lock } from "lucide-react";
import { useState } from "react";
import { binSpan, pct, price, usd, utc } from "@/lib/format";
import { ComparePoolsDialog } from "./compare-pools-dialog";
import type { Overview, Position } from "./types";
import { chipClass, FigureLabel, StatusDot, type Tone } from "./ui";

type Session = Overview["marketSession"]["session"];

export const sessionMeta: Record<Session, { label: string; short: string; tone: Tone }> = {
  regular: { label: "NYSE open", short: "Open", tone: "green" },
  pre: { label: "Pre-market", short: "Pre-market", tone: "lilac" },
  post: { label: "After hours", short: "After hours", tone: "lilac" },
  closed_overnight: { label: "NYSE closed · Overnight", short: "Closed overnight", tone: "neutral" },
  closed_weekend: { label: "NYSE closed · Weekend", short: "Closed for the weekend", tone: "amber" },
  closed_holiday: { label: "NYSE closed · Holiday", short: "Closed for a holiday", tone: "amber" },
};

/** Status vocabulary, shared with the Receipts action labels (a danger exit and a park read the same in both views). */
export const statusMeta: Record<Position["status"], { label: string; tone: Tone; idle: string }> = {
  active: { label: "Active", tone: "green", idle: "" },
  parked: { label: "Parked for close", tone: "amber", idle: "Parked in idle tokens until the Monday open settles." },
  exited: { label: "Danger exit", tone: "coral", idle: "Withdrawn on a danger signal, now in its cooldown." },
  idle: { label: "Idle", tone: "neutral", idle: "No position open. Run check to evaluate an entry." },
  blocked: { label: "Entry blocked", tone: "hollow", idle: "Entry blocked by policy on the last check." },
};

const inRangeOf = (p: Position) =>
  p.lowerPrice !== null && p.upperPrice !== null && p.currentPrice !== null &&
  p.currentPrice >= p.lowerPrice && p.currentPrice <= p.upperPrice;

/** Exits, blocked entries and active ranges the price has left: what an operator should look at first. */
const needsAttention = (p: Position) =>
  p.status === "exited" || p.status === "blocked" || (p.status === "active" && !inRangeOf(p));

type Filter = "all" | "crypto" | "stocks" | "attention";

const filters: { value: Filter; label: string; match: (p: Position) => boolean }[] = [
  { value: "all", label: "All", match: () => true },
  { value: "crypto", label: "Crypto", match: (p) => p.assetClass === "crypto" },
  { value: "stocks", label: "Tokenized stocks", match: (p) => p.assetClass === "tokenized_stock" },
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

export function PositionsView({ positions, session, onOpenReceipts, onOpenScorecard }: {
  positions: Position[];
  session: Session;
  onOpenReceipts: (poolAddress: string) => void;
  onOpenScorecard: () => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const match = filters.find((f) => f.value === filter)!.match;
  // Exceptions first, then the tracked order: the two exits sit at the top, not at rows 8 and 9.
  const shown = positions.filter(match).sort((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)));
  const runtime = positions.filter((p) => p.source === "runtime").length;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="m-0 text-[24px] leading-[1.2] font-[480] tracking-[0.01em] text-ink">Positions</h1>
          <p className="num m-0 text-[15px] text-ink-soft">
            {positions.length} pools ·{" "}
            {runtime === positions.length ? "as of the last live check"
              : runtime ? `${runtime} from the last live check, ${positions.length - runtime} from the replay`
              : "from the replay snapshot"}
          </p>
        </div>
        <ComparePoolsDialog />
      </div>

      <Ledger
        positions={positions}
        session={session}
        onShowAttention={() => setFilter("attention")}
        onOpenScorecard={onOpenScorecard}
      />

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter pools">
          {filters.map((f, index) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              className={chipClass(filter === f.value)}
              onClick={() => setFilter(f.value)}
              data-primary-filter={index === 0 ? "" : undefined}
            >
              {f.value === "attention" && <i aria-hidden className="size-[7px] rounded-full bg-coral" />}
              {f.label}
              <span className="num opacity-80">{positions.filter(f.match).length}</span>
            </button>
          ))}
        </div>

        <ul className="m-0 flex list-none flex-col rounded-[12px] bg-panel p-1 shadow-[inset_0_0_0_1px_var(--color-line)]">
          {shown.map((p, index) => (
            <li key={p.address} className={clsx(index > 0 && "border-t border-line")}>
              <PositionRow position={p} idle={idleText(p, session)} onOpenReceipts={onOpenReceipts} />
            </li>
          ))}
          {shown.length === 0 && (
            <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-5 text-[15px] text-ink-soft">
              {filter === "attention" ? "Nothing needs attention. Every active range holds its price." : "No pools in this group."}
              <button type="button" className={chipClass(false)} onClick={() => setFilter("all")}>Show all pools</button>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

/** Four answers in two seconds: capital at work, range health, market session, and the replay edge. */
function Ledger({ positions, session, onShowAttention, onOpenScorecard }: {
  positions: Position[];
  session: Session;
  onShowAttention: () => void;
  onOpenScorecard: () => void;
}) {
  const active = positions.filter((p) => p.status === "active");
  const deployed = active.reduce((sum, p) => sum + (p.deployedUsd ?? 0), 0);
  const inRange = active.filter(inRangeOf).length;
  const attention = positions.filter(needsAttention);
  const exits = attention.filter((p) => p.status === "exited").length;
  const stocks = positions.filter((p) => p.assetClass === "tokenized_stock");
  const stocksActive = stocks.filter((p) => p.status === "active").length;
  const stocksParked = stocks.filter((p) => p.status === "parked").length;
  const edge = positions.reduce((sum, p) => sum + p.replayStats.agentPnlUsd - p.replayStats.holdPnlUsd, 0);
  const sessionInfo = sessionMeta[session];
  // Inline text with an inline arrow, so a wrap never strands the arrow; the ::after pad gives a 44px touch target.
  const quietBase = "relative cursor-pointer rounded-[4px] text-left text-[13px] transition-colors duration-300 ease-calm after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']";
  const quietLink = `${quietBase} text-link hover:text-lilac`;

  return (
    <section aria-label="Portfolio summary" className="grid grid-cols-2 gap-px overflow-hidden rounded-[12px] bg-line p-px lg:grid-cols-4">
      <Cell
        label="Capital deployed"
        value={usd(deployed, { whole: true })}
        sub={<span className="num">in {active.length} of {positions.length} pools, at entry</span>}
      />
      <Cell
        label="In range"
        value={<>{inRange}<span className="text-ink-soft"> / {active.length}</span></>}
        sub={attention.length ? (
          <button type="button" className={clsx(quietBase, "text-coral hover:text-ink")} onClick={onShowAttention}>
            {exits === attention.length
              ? `${exits} danger exit${exits === 1 ? "" : "s"} · show`
              : `${attention.length} need${attention.length === 1 ? "s" : ""} attention${exits ? ` · ${exits} danger exit${exits === 1 ? "" : "s"}` : ""}`}
            <ArrowRight aria-hidden className="ml-1 inline size-3.5 align-[-2px]" />
          </button>
        ) : "Nothing needs attention"}
      />
      <Cell
        label="NYSE session"
        value={
          <span className="flex items-center gap-2">
            <i aria-hidden className={clsx("size-2 shrink-0 rounded-full", toneDot[sessionInfo.tone])} />
            <span className="truncate">{sessionInfo.short}</span>
          </span>
        }
        sub={<span className="num">{stocksActive} of {stocks.length} stock pools active{stocksParked ? ` · ${stocksParked} parked` : ""}</span>}
      />
      <Cell
        label="Edge vs 50/50 hold"
        value={<span className={edge >= 0 ? "text-green" : "text-coral"}>{usd(edge, { signed: true })}</span>}
        sub={
          <button type="button" className={quietLink} onClick={onOpenScorecard}>
            {positions.length}-pool replay · Scorecard
            <ArrowRight aria-hidden className="ml-1 inline size-3.5 align-[-2px]" />
          </button>
        }
      />
    </section>
  );
}

const toneDot: Record<Tone, string> = {
  green: "bg-green", lilac: "bg-lilac", amber: "bg-amber", coral: "bg-coral", neutral: "bg-ink-soft", hollow: "bg-ink-soft",
};

function Cell({ label, value, sub }: { label: string; value: React.ReactNode; sub: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-panel px-4 py-3.5 sm:px-5 sm:py-4">
      <FigureLabel>{label}</FigureLabel>
      <div className="num text-[19px] leading-[1.3] tracking-[0.01em] text-ink sm:text-[23px]">{value}</div>
      <div className="text-[13px] leading-[1.4] text-ink-soft">{sub}</div>
    </div>
  );
}

function PositionRow({ position: p, idle, onOpenReceipts }: { position: Position; idle: string; onOpenReceipts: (pool: string) => void }) {
  const meta = statusMeta[p.status];
  const quote = p.tokenY.symbol;
  const stock = p.assetClass === "tokenized_stock";
  const outOfRange = p.status === "active" && !inRangeOf(p);
  return (
    <div className="grid grid-cols-1 gap-3 rounded-[8px] px-3 py-3 transition-colors duration-150 hover:bg-line/40 sm:px-4 lg:grid-cols-[minmax(220px,1.05fr)_minmax(240px,1.35fr)_minmax(210px,1fr)_auto] lg:items-center lg:gap-6">
      {/* Identity */}
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 lg:justify-start">
          <span className="truncate text-[16px] font-[480] text-ink">{p.name}</span>
          <StatusDot tone={outOfRange ? "amber" : meta.tone}>{outOfRange ? "Out of range" : meta.label}</StatusDot>
        </div>
        <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-[13px] text-ink-soft">
          <span className={clsx(p.liquidityEventsSupported && "text-lilac")}>
            {p.liquidityEventsSupported ? "DLMM Pro · live events" : "Classic pool"}
          </span>
          <span aria-hidden className="text-muted">·</span>
          <span>{kindLabel(p)}</span>
          {p.complianceMode === "sim_replay_only" && (
            <span className="inline-flex items-center gap-1 text-amber" title="Tokenized-stock live execution is off in owner policy.">
              <span aria-hidden className="text-muted">·</span>
              <Lock aria-hidden className="size-3" />
              Sim only
            </span>
          )}
        </p>
      </div>

      {/* Range strip */}
      <RangeStrip position={p} idleText={idle} />

      {/* Figures */}
      <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[14px] lg:grid-cols-1 lg:gap-y-1">
        <Figure label="Price">
          {p.currentPrice === null ? "—" : (
            <>
              {price(p.currentPrice)} <span className="text-muted">{quote}</span>
              {quote !== "USDC" && p.usdClose !== null && <span className="text-muted"> · {usd(p.usdClose)}</span>}
            </>
          )}
        </Figure>
        {p.halfWidthPct !== null && <Figure label="Range">±{p.halfWidthPct.toFixed(1)}%</Figure>}
        {stock && (
          <Figure label={`vs ${p.equityTicker ?? "NYSE"} close`}>
            {p.stockSpreadPct === null ? "—" : (
              <>
                {pct(p.stockSpreadPct, { signed: true })}
                {p.lastRegularCloseUsd !== null && <span className="text-muted"> · {usd(p.lastRegularCloseUsd)}</span>}
              </>
            )}
          </Figure>
        )}
        <Figure label={p.source === "runtime" ? "Live check" : "Replay bar"}>
          <span className="text-ink-soft">{utc(p.ts)}</span>
        </Figure>
      </dl>

      <button
        type="button"
        onClick={() => onOpenReceipts(p.address)}
        className="inline-flex h-11 cursor-pointer items-center gap-1.5 justify-self-start rounded-[8px] px-3 text-[14px] font-[420] text-link transition-colors duration-200 ease-calm hover:bg-glass hover:text-lilac max-lg:-ml-3 sm:h-9 lg:justify-self-end"
        aria-label={`Receipts for ${p.name}`}
      >
        Receipts
        <ArrowRight aria-hidden className="size-4" />
      </button>
    </div>
  );
}

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 lg:flex-row lg:items-baseline lg:justify-between lg:gap-3">
      <dt className="text-[12.5px] text-muted">{label}</dt>
      <dd className="num m-0 break-words text-ink lg:text-right">{children}</dd>
    </div>
  );
}

/** Price-in-range strip: the held band of [lowerPrice, upperPrice] on a track scaled around it, and the active price. */
function RangeStrip({ position: p, idleText }: { position: Position; idleText: string }) {
  const { lowerPrice: lo, upperPrice: hi, currentPrice: now } = p;
  if (lo === null || hi === null || now === null || p.status !== "active") {
    return (
      <div className="flex flex-col gap-1.5">
        <div aria-hidden className="mt-1 h-1.5 rounded-full border border-dashed border-line-strong" />
        <p className="m-0 text-[13.5px] leading-[1.4] text-ink-soft">{idleText || "No range held."}</p>
      </div>
    );
  }
  const min = Math.min(lo, now);
  const max = Math.max(hi, now);
  const pad = (max - min) * 0.18 || max * 0.05;
  const start = min - pad;
  const span = max + pad - start;
  const at = (value: number) => `${(100 * (value - start)) / span}%`;
  const inRange = now >= lo && now <= hi;
  const nearLower = now - lo <= hi - now;
  const distance = p.distanceToEdgePct;
  const quote = p.tokenY.symbol;

  return (
    <div className="flex flex-col gap-1.5">
      <div
        className="relative h-5"
        role="img"
        aria-label={`Range ${price(lo)} to ${price(hi)} ${quote}; price ${price(now)} is ${inRange ? "inside" : "outside"} the range.`}
      >
        <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-line-strong/50" />
        <div
          className="absolute top-1/2 h-2 -translate-y-1/2 rounded-[3px] bg-lilac/45 shadow-[inset_0_0_0_1px_rgba(205,221,255,0.55)]"
          style={{ left: at(lo), width: `calc(${at(hi)} - ${at(lo)})` }}
        />
        <div
          className={clsx("absolute top-0 h-5 w-[2px] -translate-x-1/2 rounded-full", inRange ? "bg-ink" : "bg-amber")}
          style={{ left: at(now) }}
        />
      </div>
      <div className="num flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[13px]">
        <span className="text-ink-soft">
          {price(lo)} – {price(hi)} <span className="text-muted">{quote}</span>
        </span>
        <span className={clsx(inRange ? "text-ink-soft" : "text-amber")}>
          {distance === null ? null : inRange
            ? `${pct(distance)} to ${nearLower ? "lower" : "upper"} edge`
            : `${pct(Math.abs(distance))} ${now < lo ? "below" : "above"} range`}
        </span>
      </div>
      {p.lowerBinId !== null && p.upperBinId !== null && (
        <span className="num text-[12.5px] text-muted">Bins {binSpan(p.lowerBinId, p.upperBinId)}</span>
      )}
    </div>
  );
}
