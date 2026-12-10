"use client";

import clsx from "clsx";
import { ArrowUpRight, Lock } from "lucide-react";
import { useState } from "react";
import { pct, price, usd, utc } from "@/lib/format";
import { ComparePoolsDialog } from "./compare-pools-dialog";
import type { Overview, Position } from "./types";
import { chipClass, StatusPill, Tag, type Tone } from "./ui";

type Filter = "all" | "crypto" | "stocks" | "pro" | "dead";

const filters: { value: Filter; label: string; match: (p: Position) => boolean }[] = [
  { value: "all", label: "All", match: () => true },
  { value: "crypto", label: "Crypto", match: (p) => p.category === "crypto" },
  { value: "stocks", label: "Tokenized stocks", match: (p) => p.assetClass === "tokenized_stock" },
  { value: "pro", label: "DLMM Pro", match: (p) => p.category === "dlmm_pro" },
  { value: "dead", label: "Dead pools", match: (p) => p.category === "dead" },
];

export const statusMeta: Record<Position["status"], { label: string; tone: Tone; idle: string }> = {
  active: { label: "Active", tone: "green", idle: "" },
  parked: { label: "Parked · Weekend", tone: "amber", idle: "Parked in idle tokens until the Monday open settles." },
  exited: { label: "Exited · Danger", tone: "coral", idle: "Withdrawn after a danger signal. Waiting out the cooldown." },
  idle: { label: "Idle", tone: "neutral", idle: "No position open. Run check to evaluate an entry." },
  blocked: { label: "Entry blocked", tone: "hollow", idle: "Entry blocked by policy on the last check." },
};

const categoryLabel: Record<Position["category"], string> = {
  crypto: "Crypto",
  tokenized_stock: "Tokenized stock",
  dlmm_pro: "Crypto",
  dead: "Dead pool",
};

type Session = Overview["marketSession"]["session"];

/** Stock entries are held through the weekend or holiday gap (the engine's park rule), so say so instead of the generic idle line. */
function idleText(p: Position, session: Session) {
  const gap = session === "closed_weekend" || session === "closed_holiday";
  if (p.status === "idle" && p.assetClass === "tokenized_stock" && gap) {
    return "No position. Stock entries wait out the market gap until the next NYSE open settles.";
  }
  return statusMeta[p.status].idle;
}

export function PositionsView({ positions, session, onOpenReceipts }: {
  positions: Position[];
  session: Session;
  onOpenReceipts: (poolAddress: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const match = filters.find((f) => f.value === filter)!.match;
  const shown = positions.filter(match);
  const active = positions.filter((p) => p.status === "active").length;
  const runtime = positions.filter((p) => p.source === "runtime").length;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-[24px] leading-[1.2] font-[480] tracking-[0.02em] text-ink">Positions</h1>
          <p className="num text-[15px] text-ink-soft">
            {positions.length} pools · {active} in a range ·{" "}
            {runtime === positions.length ? "as of the last live check"
              : runtime ? `${runtime} from the last live check, ${positions.length - runtime} from the replay`
              : "from the replay snapshot"}
          </p>
        </div>
        <ComparePoolsDialog />
      </div>

      <div className="flex">
        <div className="-mx-4 flex flex-1 gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="group" aria-label="Filter pools">
          {filters.map((f) => (
            <button key={f.value} type="button" aria-pressed={filter === f.value} className={chipClass(filter === f.value)} onClick={() => setFilter(f.value)}>
              {f.label}
              <span className="num opacity-70">{positions.filter(f.match).length}</span>
            </button>
          ))}
        </div>
      </div>

      <ul className="flex flex-col rounded-[12px] bg-panel p-1.5 shadow-[inset_0_0_0_1px_var(--color-line)]">
        {shown.map((p, index) => (
          <li key={p.address} className={clsx(index > 0 && "border-t border-line")}>
            <PositionRow position={p} idle={idleText(p, session)} onOpenReceipts={onOpenReceipts} />
          </li>
        ))}
        {shown.length === 0 && <li className="px-4 py-6 text-[15px] text-muted">No pools in this group.</li>}
      </ul>
    </div>
  );
}

function PositionRow({ position: p, idle, onOpenReceipts }: { position: Position; idle: string; onOpenReceipts: (pool: string) => void }) {
  const meta = statusMeta[p.status];
  const quote = p.tokenY.symbol;
  const stock = p.assetClass === "tokenized_stock";
  return (
    <div className="grid grid-cols-1 gap-4 rounded-[8px] px-3 py-4 transition-colors duration-150 hover:bg-line/40 sm:px-4 lg:grid-cols-[minmax(220px,1.1fr)_minmax(240px,1.4fr)_minmax(200px,1fr)_auto] lg:items-center lg:gap-6">
      {/* Identity */}
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-3 lg:justify-start">
          <span className="truncate text-[17px] font-[480] text-ink">{p.name}</span>
          <span className="lg:hidden"><StatusPill tone={meta.tone}>{meta.label}</StatusPill></span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Tag tone={p.dex === "meteora-dlmm-pro" ? "lilac" : "plain"}>{p.dex === "meteora-dlmm-pro" ? "DLMM Pro" : "DLMM"}</Tag>
          <Tag>{categoryLabel[p.category]}</Tag>
          {p.complianceMode === "sim_replay_only" && (
            <Tag tone="amber" title="Tokenized-stock live execution is disabled in owner policy.">
              <Lock aria-hidden className="size-3" />
              Sim &amp; Replay only
            </Tag>
          )}
        </div>
        <span className="hidden lg:block"><StatusPill tone={meta.tone}>{meta.label}</StatusPill></span>
      </div>

      {/* Range strip */}
      <RangeStrip position={p} idleText={idle} />

      {/* Figures */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[14px] lg:grid-cols-1 lg:gap-y-1.5">
        <Figure label="Price">
          {p.currentPrice === null ? "—" : (
            <>
              {price(p.currentPrice)} <span className="text-muted">{quote}</span>
              {quote !== "USDC" && p.usdClose !== null && <span className="text-muted"> · {usd(p.usdClose)}</span>}
            </>
          )}
        </Figure>
        {p.halfWidthPct !== null && <Figure label="Range">±{p.halfWidthPct.toFixed(1)}%</Figure>}
        <Figure label="Liq. events">
          {p.liquidityEventsSupported
            ? <span className="text-green">DLMM Pro · live</span>
            : <span className="text-ink-soft">Classic · HTTP 400</span>}
        </Figure>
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
          <span className="font-mono text-[12.5px] text-ink-soft">{utc(p.ts)}</span>
        </Figure>
      </dl>

      <button
        type="button"
        onClick={() => onOpenReceipts(p.address)}
        className="inline-flex h-11 cursor-pointer items-center justify-center gap-1.5 justify-self-start rounded-full px-4 text-[14px] font-[420] text-link shadow-[inset_0_0_0_1px_var(--color-line-strong)] transition-colors duration-300 ease-calm hover:bg-glass hover:text-lilac lg:justify-self-end"
        aria-label={`Receipts for ${p.name}`}
      >
        Receipts
        <ArrowUpRight aria-hidden className="size-4" />
      </button>
    </div>
  );
}

const bin = (id: number | null) => id === null ? "—" : id < 0 ? `\u2212${-id}` : String(id);

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 lg:flex-row lg:items-baseline lg:justify-between lg:gap-3">
      <dt className="text-[12px] tracking-[0.02em] text-muted">{label}</dt>
      <dd className="num m-0 break-words text-ink lg:text-right">{children}</dd>
    </div>
  );
}

/** Price-in-range strip: the held band of [lowerPrice, upperPrice] on a track scaled around it, and the active price. */
function RangeStrip({ position: p, idleText }: { position: Position; idleText: string }) {
  const { lowerPrice: lo, upperPrice: hi, currentPrice: now } = p;
  if (lo === null || hi === null || now === null || p.status !== "active") {
    return (
      <div className="flex flex-col gap-2">
        <div aria-hidden className="h-2 rounded-full border border-dashed border-line-strong" />
        <p className="text-[13.5px] leading-[1.4] text-ink-soft">{idleText || "No range held."}</p>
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
    <div className="flex flex-col gap-2">
      <div
        className="relative h-6"
        role="img"
        aria-label={`Range ${price(lo)} to ${price(hi)} ${quote}; price ${price(now)} is ${inRange ? "inside" : "outside"} the range.`}
      >
        <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-line-strong/50" />
        <div
          className="absolute top-1/2 h-2 -translate-y-1/2 rounded-[3px] bg-lilac/45 shadow-[inset_0_0_0_1px_rgba(205,221,255,0.55)]"
          style={{ left: at(lo), width: `calc(${at(hi)} - ${at(lo)})` }}
        />
        <div
          className={clsx("absolute top-0 h-6 w-[2px] -translate-x-1/2 rounded-full", inRange ? "bg-ink" : "bg-amber")}
          style={{ left: at(now) }}
        />
      </div>
      <div className="num flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[13px]">
        <span className="text-ink-soft">
          {price(lo)} – {price(hi)} <span className="text-muted">{quote}</span>
        </span>
        <span className="font-mono text-[12px] text-muted">
          bins {bin(p.lowerBinId)} to {bin(p.upperBinId)}
        </span>
      </div>
      {distance !== null && (
        <p className={clsx("num text-[13px]", inRange ? "text-ink-soft" : "text-amber")}>
          {inRange
            ? `${pct(distance)} to the ${nearLower ? "lower" : "upper"} edge`
            : `Out of range · ${pct(Math.abs(distance))} ${now < lo ? "below the lower" : "above the upper"} edge`}
        </p>
      )}
    </div>
  );
}
