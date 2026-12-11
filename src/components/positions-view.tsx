"use client";

import { ChevronDown, LoaderCircle, Search, X } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { binSpan, pct, price, tone, usd, usdCompact, utc } from "@/lib/format";
import { ComparePoolsDialog } from "./compare-pools-dialog";
import { needsAttention, rangeState } from "./position-summary";
import type { Position } from "./types";
import { TokenPair } from "./token-pair";
import { ArrowAction, buttonClass, Disclosure, type Tone } from "./ui";

const statusMeta: Record<Position["status"], { label: string; tone: Tone; idle: string }> = {
  active: { label: "In range", tone: "sage", idle: "" },
  parked: { label: "Parked", tone: "amber", idle: "The strategy holds both tokens outside the pool until re-entry." },
  exited: { label: "Exit signal", tone: "rose", idle: "Ranger flagged this pool for exit. Open its activity to see what triggered the signal." },
  idle: { label: "No entry", tone: "neutral", idle: "Ranger didn’t propose opening a position at the last check." },
  blocked: { label: "Blocked", tone: "amber", idle: "Your pool settings blocked entry at the last check." },
  unchecked: { label: "Unchecked", tone: "neutral", idle: "Check the pools to evaluate this pair." },
};

type Filter = "all" | "crypto" | "stocks" | "attention";

const filters: { value: Filter; label: string; match: (p: Position) => boolean }[] = [
  { value: "all", label: "All pools", match: () => true },
  { value: "stocks", label: "Stocks", match: (p) => p.assetClass === "tokenized_stock" },
  { value: "crypto", label: "Crypto", match: (p) => p.assetClass === "crypto" },
  { value: "attention", label: "Flagged", match: needsAttention },
];

type PoolActions = {
  onOpenReceipts: (pool: string) => void;
  onOpenScorecard: (pool: string | null) => void;
};

type PositionsProps = PoolActions & {
  positions: Position[];
  updatedAt: string | null;
  runButton: RefObject<HTMLButtonElement | null>;
  singleKeys: boolean;
  running: boolean;
  onRunCheck: () => void;
};

const lastCheck = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function PositionsView({
  positions, updatedAt, runButton, singleKeys, running, onRunCheck, ...actions
}: PositionsProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const checked = positions.some((p) => p.ts !== null);
  const attention = positions.filter(needsAttention).length;
  const normalize = (text: string) => text.toLowerCase().replace(/[\s/]/g, "");
  const match = filters.find((f) => f.value === filter)!.match;
  const shown = positions.filter((p) => match(p) && (
    normalize(p.name).includes(normalize(query)) || p.address.includes(query.trim())
  ));

  return (
    <div>
      <div className="pool-intro">
        <div>
          <h1 id="heading-positions" tabIndex={-1} className="font-semibold text-ink outline-none">Meteora pools</h1>
          <p>Check the tracked pools independently of your portfolio. Ranger suggests when to enter, rebalance or exit.</p>
        </div>
        <div className="pool-actions">
          <ComparePoolsDialog />
          <button type="button" ref={runButton} aria-keyshortcuts={singleKeys ? "R" : undefined}
            className={buttonClass.primary} onClick={onRunCheck} disabled={running}>
            {running ? <><LoaderCircle aria-hidden size={15} className="motion-safe:animate-spin" />Checking…</> : `Check ${positions.length} pools`}
          </button>
        </div>
      </div>
      <section aria-label="Tracked pools" data-empty={!checked || undefined}>
        <div className="pool-toolbar">
          <div role="group" aria-label="Filter pools" className="pool-filters">
            {filters.map((f) => (
              <button type="button" key={f.value} value={f.value}
                aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
                {f.label}{f.value === "attention" && attention > 0 && <span>{attention}</span>}
              </button>
            ))}
          </div>
          {checked && updatedAt && <time className="last-check" dateTime={updatedAt}>Last check {lastCheck.format(new Date(updatedAt))} UTC</time>}
          <div className="pool-search">
            <Search size={16} aria-hidden />
            <input ref={search} type="search" data-primary-filter="" value={query} onChange={(e) => setQuery(e.target.value)}
              aria-label="Search pools by name or address" placeholder="Search pools" />
            {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); search.current?.focus(); }}><X size={16} aria-hidden /></button>}
          </div>
        </div>
        {shown.length ? (
          <>
            <div className="pool-grid pool-head" aria-hidden>
              <span>Pool</span><span>Price</span><span>24h change</span><span className="volume">24h volume</span>
              <span className="range-cell">Liquidity range</span><span>Status</span>
            </div>
            <ul className="list-none p-0">
              {shown.map((p) => (
                <PositionRow key={p.address} position={p} open={expanded === p.address}
                  onToggle={() => setExpanded(expanded === p.address ? null : p.address)}
                  {...actions} />
              ))}
            </ul>
          </>
        ) : (
          <div className="flex flex-col items-center border-t border-line px-4 py-9 text-sm" role="status">
            {filter === "attention" && !query ? "No pools need attention." : "No pools match these filters."}
            <ArrowAction onClick={() => { setQuery(""); setFilter("all"); }}>Show all pools</ArrowAction>
          </div>
        )}
      </section>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 text-[13px] text-muted">
        {!checked && <ArrowAction onClick={() => actions.onOpenScorecard(null)}>Explore backtests</ArrowAction>}
        <Disclosure summary="About the data">
          <p className="max-w-prose text-sm">
            Prices use the second token in each pair. Change and volume cover the 24 hours through the last hourly candle.
            The marker shows the pool price at the last check. Each range has its own scale.
            Ranger models positions unless it can verify them in a wallet.
          </p>
        </Disclosure>
      </div>
    </div>
  );
}

function PositionRow({ position: p, open, onToggle, onOpenReceipts, onOpenScorecard }: PoolActions & {
  position: Position; open: boolean; onToggle: () => void;
}) {
  const state = rangeState(p);
  const status = state === "out" ? { label: "Out of range", tone: "amber" }
    : state === "unpriced" ? { label: "Unpriced", tone: "neutral" } : statusMeta[p.status];
  const quote = p.tokenY.symbol;
  const variant = p.name.match(/\((.*)\)$/)?.[1] ?? (p.tokenX.symbol === "SOL" ? "DLMM" : null);
  const isStock = p.assetClass === "tokenized_stock";
  return (
    <li className="pool-item">
      <button type="button" className="pool-grid pool-row" onClick={onToggle} aria-expanded={open}
        aria-controls={open ? `detail-${p.address}` : undefined}>
        <span className="pool-name">
          <TokenPair pool={p} />
          <span>
            <strong>{p.tokenX.symbol} <span className="font-normal text-muted">/</span> {quote}</strong>
            {variant && <small>{variant === "10bp" ? "DLMM 10bp" : variant}</small>}
            {p.category === "dead" && <small>Risk test</small>}
          </span>
        </span>
        <span className="spot">
          <span className="sr-only">Price </span>
          {p.currentPrice === null ? "—" : <>{price(p.currentPrice)} <small>{quote}</small></>}
        </span>
        <span className={`change ${p.change24hPct === null ? "text-muted" : tone(p.change24hPct)}`}>
          <span className="sr-only">24h change </span>{p.change24hPct === null ? "—" : pct(p.change24hPct, { signed: true })}
        </span>
        <span className="volume">
          <span className="sr-only">24h volume </span>{p.volume24hUsd === null ? "—" : usdCompact(p.volume24hUsd)}
        </span>
        <span className="range-cell">
          {p.lowerPrice !== null && p.upperPrice !== null && p.status === "active"
            ? <RangeBand low={p.lowerPrice} high={p.upperPrice} spot={p.currentPrice} />
            : <span className="no-range">—</span>}
        </span>
        <span className="pool-status" data-tone={status.tone}>{status.label}</span>
        <ChevronDown aria-hidden className="row-chevron" size={17} />
      </button>
      {open && (
        <div className="pool-detail" id={`detail-${p.address}`}>
          {state === "none" && <p>{statusMeta[p.status].idle}</p>}
          <dl>
            {p.volume24hUsd !== null && <div className="detail-volume"><dt>24h volume</dt><dd>{usd(p.volume24hUsd)}</dd></div>}
            <div><dt>Data as of</dt><dd>{p.ts === null ? "Unchecked" : utc(p.ts)}</dd></div>
            {p.deployedUsd !== null && <div><dt>{p.observedOnChain ? "On-chain" : "Modeled"} capital</dt><dd>{usd(p.deployedUsd)}</dd></div>}
            {p.usdClose !== null && quote !== "USDC" && <div><dt>USD close</dt><dd>{usd(p.usdClose)}</dd></div>}
            {p.halfWidthPct !== null && <div><dt>Half-width</dt><dd>±{pct(p.halfWidthPct, { digits: 1 })}</dd></div>}
            {p.distanceToEdgePct !== null && <div><dt>{state === "out" ? "Outside range" : "Nearest edge"}</dt><dd>{pct(Math.abs(p.distanceToEdgePct))}</dd></div>}
            {p.lowerBinId !== null && p.upperBinId !== null && <div><dt>Bins</dt><dd>{binSpan(p.lowerBinId, p.upperBinId)}</dd></div>}
            {isStock && <>
              <div><dt>vs {p.equityTicker} close</dt><dd>{p.stockSpreadPct === null ? "No reference" : pct(p.stockSpreadPct, { signed: true })}
                {p.lastRegularCloseUsd !== null && ` · ${usd(p.lastRegularCloseUsd)}`}</dd></div>
            </>}
            {p.ts !== null && <div><dt>Liquidity events</dt><dd>{p.liquidityEventsSupported ? "Supported" : "Unavailable"}</dd></div>}
          </dl>
          {p.strategyProfile && <p>Verified profile · {p.strategyProfile.title}</p>}
          {p.complianceMode === "paused" && <p className="text-amber">Stock transactions are disabled in Pool settings.</p>}
          <div className="flex flex-wrap gap-x-6">
            {p.ts !== null && <ArrowAction onClick={() => onOpenReceipts(p.address)} label={`Activity for ${p.name}`}>View activity</ArrowAction>}
            <ArrowAction onClick={() => onOpenScorecard(p.address)} label={`Backtest for ${p.name}`}>View backtest</ArrowAction>
          </div>
        </div>
      )}
    </li>
  );
}

function RangeBand({ low, high, spot }: { low: number; high: number; spot: number | null }) {
  const start = Math.min(low, spot ?? low);
  const span = Math.max(high, spot ?? high) - start;
  const at = (n: number) => span ? 9 + 82 * (n - start) / span : 50;
  return (
    <span className="range">
      <span className="rail" aria-hidden>
        <span style={{ left: `${at(low)}%`, width: `${at(high) - at(low)}%` }} />
        {spot !== null && <i style={{ left: `${at(spot)}%` }} />}
      </span>
      <span className="sr-only">Range </span>
      <span className="flex justify-between"><span>{price(low)}</span><span className="sr-only"> to </span><span>{price(high)}</span></span>
    </span>
  );
}
