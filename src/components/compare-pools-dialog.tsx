"use client";

import { Dialog } from "@base-ui/react/dialog";
import clsx from "clsx";
import { RotateCw, X } from "lucide-react";
import { useRef, useState } from "react";
import { pct, usd, usdCompact, utc } from "@/lib/format";
import { markOpener, returnFocus } from "./slide-over";
import type { ScreenedPool } from "./types";
import { buttonClass, CoinGeckoCredit, fetchJson, fieldClass, FigureLabel, Segmented, Tag } from "./ui";

const TRACKED_KEY = "__tracked__";

// Quick picks beside the mint field: full tracked screening plus one crypto venue and two tokenized stocks.
const presets = [
  { symbol: "Tracked", mint: TRACKED_KEY },
  { symbol: "SOL", mint: "So11111111111111111111111111111111111111112" },
  { symbol: "NVDAx", mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" },
  { symbol: "TSLAx", mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB" },
];

interface ScreeningPayload {
  mode: "live" | "snapshot";
  asOf: string;
  snapshotSha256?: string;
  pools: ScreenedPool[];
  fallbackReason?: string;
}

interface DiscoverPayload {
  mint?: string;
  endpoint?: string;
  fetchedAt?: string;
  pools?: { id: string; dexId: string | null; attributes: Record<string, unknown> & { address: string; name: string } }[];
  screening?: ScreeningPayload;
}

interface Row {
  address: string;
  name: string;
  dex: string;
  meteora: boolean;
  liquidityUsd: number;
  volume24hUsd: number;
}

const flagText: Record<string, string> = {
  thin_tvl: "Thin TVL",
  drought_chronic: "Chronic drought",
  low_fee_lvr: "Low base fee/LVR",
  fee_lvr_unmeasured: "Fee/LVR unmeasured",
  short_history: "Short history",
  stale_prints: "Stale prints",
  exit_cost_high: "High exit cost",
  known_dead: "Dead pool",
  config_unverified: "Config unverified",
  liquidity_outflow: "Liquidity outflow",
  regime_shift: "Volume shift",
  stock_spread_high: "High spread",
  stock_spread_unmeasured: "Spread unmeasured",
};

const fallbackCopy: Record<string, string> = {
  coingecko_key_missing: "No CoinGecko API key configured; showing deterministic screening from the committed snapshot.",
  live_discovery_unavailable: "Live CoinGecko lookup unavailable; showing deterministic screening from the committed snapshot.",
  live_enrichment_unavailable: "Live Meteora enrichment timed out; showing deterministic screening from the committed snapshot.",
};

function toRows(payload: DiscoverPayload): Row[] {
  return (payload.pools ?? []).map(({ dexId, attributes }) => {
    const volume = attributes.volume_usd;
    const h24 = volume && typeof volume === "object" && "h24" in volume ? Number(volume.h24) : 0;
    const dex = dexId ?? "unknown";
    return {
      address: attributes.address,
      name: attributes.name,
      dex,
      meteora: dex.startsWith("meteora"),
      liquidityUsd: Number(attributes.reserve_in_usd) || 0,
      volume24hUsd: Number.isFinite(h24) ? h24 : 0,
    };
  }).sort((a, b) => b.liquidityUsd - a.liquidityUsd);
}

const dexName = (id: string) =>
  id.split("-").map((part) => part.length <= 4 && part !== "orca" ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)).join(" ");

const tierBadge = (tier: ScreenedPool["tier"]): { label: string; tone: "sage" | "amber" | "rose" } =>
  tier === "recommended" ? { label: "Recommended", tone: "sage" }
    : tier === "watchlist" ? { label: "Watchlist", tone: "amber" }
      : { label: "Avoid", tone: "rose" };

// A Solana mint is a base58 public key: 32 to 44 characters, no 0, O, I or l.
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

type CompareState =
  | { status: "idle" }
  | { status: "invalid"; query: string }
  | { status: "loading"; query: string }
  | { status: "error"; query: string; error: string }
  | { status: "done"; query: string; data: DiscoverPayload };

const symbolFor = (mint: string) => presets.find((p) => p.mint === mint)?.symbol;

/** Every result, empty and error state is titled with exactly what was submitted. */
function QueryTitle({ query }: { query: string }) {
  if (query === TRACKED_KEY) {
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="m-0 font-display text-[21px] leading-[1.2] font-semibold text-ink">Tracked Meteora pool screening</h3>
        <p className="m-0 text-[13px] text-muted">Ranked by trailing 30-day base fee/LVR, exit capacity at 100 bps, candle coverage and risk flags.</p>
      </div>
    );
  }
  const symbol = symbolFor(query);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <h3 className="m-0 font-display text-[21px] leading-[1.2] font-semibold text-ink">{symbol ? `Pools for ${symbol}` : "Pools for this mint"}</h3>
      <p className="m-0 font-mono text-[12.5px] break-all text-muted">{query}</p>
    </div>
  );
}

export function ComparePoolsDialog() {
  const [mint, setMint] = useState("");
  const [state, setState] = useState<CompareState>({ status: "idle" });
  // Only the newest request may write state: older responses are aborted, and a late one is ignored by sequence.
  const sequence = useRef(0);
  const inflight = useRef<AbortController | null>(null);

  async function compare(target: string) {
    const query = target.trim();
    if (!query) return;
    if (query !== TRACKED_KEY) setMint(query);
    inflight.current?.abort();
    const id = ++sequence.current;
    if (query !== TRACKED_KEY && !MINT.test(query)) {
      setState({ status: "invalid", query });
      return;
    }
    const controller = new AbortController();
    inflight.current = controller;
    setState({ status: "loading", query });
    try {
      const url = query === TRACKED_KEY
        ? "/api/pools/discover?scope=tracked"
        : `/api/pools/discover?mint=${encodeURIComponent(query)}&mode=auto`;
      const data = await fetchJson<DiscoverPayload>(url, { signal: controller.signal });
      if (id === sequence.current) setState({ status: "done", query, data });
    } catch (error) {
      if (id === sequence.current && !controller.signal.aborted) setState({ status: "error", query, error: (error as Error).message });
    }
  }

  /** Closing cancels the request and clears the query, error and results, so the dialog always reopens fresh. */
  function onOpenChange(open: boolean) {
    if (open) return;
    inflight.current?.abort();
    inflight.current = null;
    sequence.current += 1;
    setMint("");
    setState({ status: "idle" });
  }

  const rows = state.status === "done" ? toRows(state.data) : [];
  const screening = state.status === "done" ? state.data.screening : undefined;
  const screenedPools = screening?.pools ?? [];
  const sum = (list: Row[], pick: (r: Row) => number) => list.reduce((total, r) => total + pick(r), 0);
  const meteora = rows.filter((r) => r.meteora);
  const others = rows.filter((r) => !r.meteora);
  const totalLiquidity = sum(rows, (r) => r.liquidityUsd);
  const activeMint = state.status === "idle" ? "" : state.query;

  return (
    <Dialog.Root onOpenChange={onOpenChange}>
      <Dialog.Trigger className={buttonClass.secondary} onClick={(event) => markOpener(event.currentTarget)}>Discover pools</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgba(38,27,18,0.28)] transition-opacity duration-200 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center sm:p-6">
          <Dialog.Popup finalFocus={() => returnFocus()} className="plate-framed flex max-h-[min(820px,calc(100dvh-24px))] w-full max-w-[840px] flex-col overflow-hidden outline-none transition-[opacity,translate] duration-200 ease-calm data-ending-style:translate-y-[4px] data-ending-style:opacity-0 data-starting-style:translate-y-[4px] data-starting-style:opacity-0">
            <div className="flex items-start justify-between gap-4 border-b border-line-strong px-5 pt-5 pb-4 sm:px-7">
              <div className="flex flex-col gap-1">
                <Dialog.Title className="m-0 font-display text-[28px] leading-[1.1] font-semibold text-ink">Discover and screen pools</Dialog.Title>
                <Dialog.Description className="m-0 text-[14.5px] text-ink-soft">
                  Rank Meteora DLMM and DLMM Pro pools by fee yield, exit capacity, telemetry support and risk flags, alongside cross-DEX liquidity.
                </Dialog.Description>
              </div>
              <Dialog.Close aria-label="Close" className={buttonClass.icon}>
                <X aria-hidden className="size-4" />
              </Dialog.Close>
            </div>

            <div className="flex flex-col gap-2.5 px-5 py-4 sm:px-7">
              <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
                <form className="flex min-w-0 flex-1 gap-2" onSubmit={(event) => { event.preventDefault(); void compare(mint); }} noValidate>
                  <label className="sr-only" htmlFor="compare-mint">Token mint address</label>
                  <input
                    id="compare-mint"
                    value={mint}
                    onChange={(event) => {
                      setMint(event.target.value);
                      if (state.status === "invalid") setState({ status: "idle" });
                    }}
                    placeholder="Paste a Solana token mint"
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={state.status === "invalid" || undefined}
                    aria-describedby="compare-hint compare-status"
                    className={clsx(fieldClass, "min-w-0 flex-1 font-mono text-[13px] placeholder:font-sans placeholder:text-[15px]")}
                  />
                  <button
                    type="submit"
                    className={buttonClass.secondary}
                    disabled={state.status === "loading" || !mint.trim()}
                    aria-busy={state.status === "loading" || undefined}
                  >
                    {state.status === "loading" ? "Screening…" : "Screen"}
                  </button>
                </form>
                <Segmented
                  label="Quick picks"
                  value={presets.find((p) => p.mint === activeMint)?.mint ?? ""}
                  onChange={(value) => void compare(value)}
                  options={presets.map((p) => ({ value: p.mint, label: p.symbol }))}
                />
              </div>
              <p id="compare-hint" className="m-0 text-[13.5px] leading-[1.45] text-ink-soft">
                Pick Tracked for the full 11-pool screening ledger offline, or screen any Solana mint live via CoinGecko and Meteora.
              </p>
            </div>

            <div
              id="compare-status"
              aria-live="polite"
              className={clsx(state.status !== "idle" && "scroll-quiet flex-1 overflow-y-auto border-t border-line-strong px-5 py-4 sm:px-7")}
            >
              {state.status !== "idle" && <QueryTitle query={state.query} />}
              {state.status === "invalid" && (
                <p className="m-0 mt-3 text-[14.5px] leading-[1.5] text-ink">
                  That isn’t a Solana mint address. <span className="text-ink-soft">Mints are 32 to 44 base58 characters, like the presets above.</span>
                </p>
              )}
              {state.status === "loading" && (
                <div className="mt-3 flex flex-col gap-3">
                  <div className="progress-line" role="progressbar" aria-label="Screening pools" />
                  <p className="m-0 text-[14.5px] text-ink-soft">Fetching CoinGecko markets and Meteora pool configs…</p>
                </div>
              )}
              {state.status === "error" && (
                <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="m-0 min-w-0 text-[14.5px] leading-[1.5] text-ink">
                    Couldn’t screen these pools. <span className="text-ink-soft">{state.error}</span>
                  </p>
                  <button type="button" className={clsx(buttonClass.secondary, "gap-1.5")} onClick={() => void compare(state.query)}>
                    <RotateCw aria-hidden className="size-3.5" />
                    Retry
                  </button>
                </div>
              )}
              {state.status === "done" && screening && (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-ink-soft">
                  <Tag tone={screening.mode === "live" ? "sage" : "plain"}>
                    {screening.mode === "live" ? "Live CoinGecko + Meteora" : "Snapshot fallback"}
                  </Tag>
                  {screening.fallbackReason && (
                    <span>{fallbackCopy[screening.fallbackReason] ?? screening.fallbackReason}</span>
                  )}
                </div>
              )}
              {state.status === "done" && rows.length === 0 && screenedPools.length === 0 && (
                <p className="m-0 mt-3 text-[14.5px] leading-[1.5] text-ink">
                  {screening?.mode === "snapshot"
                    ? <>This mint is not in the 11-pool offline snapshot. <span className="text-ink-soft">Try Tracked, SOL, NVDAx, TSLAx, or configure COINGECKO_API_KEY for live lookup.</span></>
                    : <>No Solana pools list this token on CoinGecko yet. <span className="text-ink-soft">Check the mint, or try a preset.</span></>}
                </p>
              )}
              {state.status === "done" && (rows.length > 0 || screenedPools.length > 0) && (
                <div className="mt-4 flex flex-col gap-5">

                  {screenedPools.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <FigureLabel>Meteora candidate screening ({screenedPools.length})</FigureLabel>
                      <div
                        role="region"
                        aria-label="Meteora pool screening scores"
                        tabIndex={0}
                        className="scroll-quiet -mx-1 overflow-x-auto px-1 focus-visible:-outline-offset-2"
                      >
                        <table className="num w-full min-w-[680px] border-collapse text-[13.5px]">
                          <thead>
                            <tr className="border-b border-line-strong text-left text-[12px] tracking-[0.06em] text-muted uppercase">
                              <th className="py-2 pr-3 font-semibold">Pool</th>
                              <th className="py-2 pr-3 font-semibold">Tier</th>
                              <th className="py-2 pr-3 text-right font-semibold">Score</th>
                              <th className="py-2 pr-3 text-right font-semibold">30d Fee/LVR</th>
                              <th className="py-2 pr-3 text-right font-semibold">Exit cap</th>
                              <th className="py-2 pr-3 text-right font-semibold">Rec. size</th>
                              <th className="py-2 font-semibold">Flags</th>
                            </tr>
                          </thead>
                          <tbody>
                            {screenedPools.map((pool) => {
                              const badge = tierBadge(pool.tier);
                              return (
                                <tr key={pool.poolAddress} className="border-t border-line">
                                  <td className="py-2.5 pr-3">
                                    <span className="flex flex-col">
                                      <span className="font-semibold text-ink">{pool.poolName}</span>
                                      <span className="text-[12px] text-muted">
                                        {pool.liquidityEventsSupported ? "DLMM Pro · events" : "Classic DLMM"} · {pct(pool.realCandleCoveragePct, { digits: 0 })} real bars
                                      </span>
                                    </span>
                                  </td>
                                  <td className="py-2.5 pr-3"><Tag tone={badge.tone}>{badge.label}</Tag></td>
                                  <td className="py-2.5 pr-3 text-right font-semibold text-ink">{pool.score}</td>
                                  <td className="py-2.5 pr-3 text-right text-ink">{pool.feeToLvrRatio === null ? "—" : `${pool.feeToLvrRatio.toFixed(2)}×`}</td>
                                  <td className="py-2.5 pr-3 text-right text-ink">{usdCompact(pool.exitCapacityUsd)}</td>
                                  <td className="py-2.5 pr-3 text-right text-ink">{pool.recommendedCapitalUsd > 0 ? usd(pool.recommendedCapitalUsd, { whole: true }) : "$0"}</td>
                                  <td className="py-2.5 text-[12.5px] text-ink-soft">
                                    {pool.flags.length ? pool.flags.slice(0, 3).map((f) => flagText[f] ?? f).join(", ") : "None"}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {rows.length > 0 && (
                    <div className="flex flex-col gap-3">
                      <div className="grid grid-cols-2 border-y border-line-strong">
                        <Share label="Meteora" rows={meteora} total={totalLiquidity} className="border-r border-line" />
                        <Share label="Other venues" rows={others} total={totalLiquidity} />
                      </div>
                      <div
                        role="region"
                        aria-label={`Venues for ${symbolFor(state.query) ?? "this mint"}`}
                        tabIndex={0}
                        className="scroll-quiet -mx-1 overflow-x-auto px-1 focus-visible:-outline-offset-2"
                      >
                        <table className="num w-full min-w-[520px] border-collapse text-[14px]">
                          <thead>
                            <tr className="text-left text-[12px] tracking-[0.06em] text-muted uppercase">
                              <th className="py-2 pr-3 font-semibold">Pool</th>
                              <th className="py-2 pr-3 font-semibold">Venue</th>
                              <th className="py-2 pr-3 text-right font-semibold">Liquidity</th>
                              <th className="py-2 text-right font-semibold">24h volume</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((r) => (
                              <tr key={r.address} className="border-t border-line">
                                <td className="py-2.5 pr-3 text-ink">{r.name}</td>
                                <td className="py-2.5 pr-3">
                                  <span className={clsx("inline-flex items-center gap-2", r.meteora ? "font-semibold text-ink" : "text-ink-soft")}>
                                    <i aria-hidden className={clsx("size-[7px] rounded-full", r.meteora ? "bg-accent" : "bg-track")} />
                                    {dexName(r.dex)}
                                  </span>
                                </td>
                                <td className="py-2.5 pr-3 text-right text-ink">{usdCompact(r.liquidityUsd)}</td>
                                <td className="py-2.5 text-right text-ink">{usdCompact(r.volume24hUsd)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col gap-1 border-t border-line pt-3">
                    {state.data.endpoint && (
                      <p className="m-0 font-mono text-[12px] break-all text-muted select-all">{state.data.endpoint}</p>
                    )}
                    {(state.data.fetchedAt ?? screening?.asOf) && (
                      <p className="num m-0 text-[12.5px] text-muted">
                        Data as of {utc(Date.parse(state.data.fetchedAt ?? screening!.asOf) / 1000)}
                      </p>
                    )}
                    <CoinGeckoCredit extra=" · Bin steps and fee configs from Meteora DLMM / DLMM Pro" />
                  </div>
                </div>
              )}
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Share({ label, rows, total, className }: { label: string; rows: Row[]; total: number; className?: string }) {
  const liquidity = rows.reduce((sum, r) => sum + r.liquidityUsd, 0);
  const volume = rows.reduce((sum, r) => sum + r.volume24hUsd, 0);
  return (
    <div className={clsx("px-1 py-3 sm:px-4", className, label === "Other venues" && "pl-4")}>
      <FigureLabel>{label} · {rows.length} {rows.length === 1 ? "pool" : "pools"}</FigureLabel>
      <div className="num mt-1 font-serif text-[24px] font-medium text-ink">{usdCompact(liquidity)}</div>
      <div className="num text-[13.5px] text-ink-soft">
        {total > 0 ? `${((100 * liquidity) / total).toFixed(1)}% of listed liquidity` : "—"} · {usdCompact(volume)} 24h
      </div>
    </div>
  );
}
