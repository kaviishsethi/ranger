"use client";

import { Dialog } from "@base-ui/react/dialog";
import clsx from "clsx";
import { RotateCw, X } from "lucide-react";
import { useRef, useState } from "react";
import { usdCompact, utc } from "@/lib/format";
import { markOpener, returnFocus } from "./slide-over";
import { buttonClass, CoinGeckoCredit, fetchJson, fieldClass, FigureLabel, Segmented } from "./ui";

// Three quick picks beside the mint field: one crypto venue and the two most traded tokenized stocks.
const presets = [
  { symbol: "SOL", mint: "So11111111111111111111111111111111111111112" },
  { symbol: "NVDAx", mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" },
  { symbol: "TSLAx", mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB" },
];

interface DiscoverPayload {
  mint: string;
  endpoint: string;
  fetchedAt: string;
  pools: { id: string; dexId: string | null; attributes: Record<string, unknown> & { address: string; name: string } }[];
}

interface Row {
  address: string;
  name: string;
  dex: string;
  meteora: boolean;
  liquidityUsd: number;
  volume24hUsd: number;
}

function toRows(payload: DiscoverPayload): Row[] {
  return payload.pools.map(({ dexId, attributes }) => {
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
    setMint(query);
    inflight.current?.abort();
    const id = ++sequence.current;
    if (!MINT.test(query)) {
      setState({ status: "invalid", query });
      return;
    }
    const controller = new AbortController();
    inflight.current = controller;
    setState({ status: "loading", query });
    try {
      const data = await fetchJson<DiscoverPayload>(`/api/pools/discover?mint=${encodeURIComponent(query)}`, { signal: controller.signal });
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
  const sum = (list: Row[], pick: (r: Row) => number) => list.reduce((total, r) => total + pick(r), 0);
  const meteora = rows.filter((r) => r.meteora);
  const others = rows.filter((r) => !r.meteora);
  const totalLiquidity = sum(rows, (r) => r.liquidityUsd);
  const activeMint = state.status === "idle" ? "" : state.query;

  return (
    <Dialog.Root onOpenChange={onOpenChange}>
      <Dialog.Trigger className={buttonClass.secondary} onClick={(event) => markOpener(event.currentTarget)}>Compare pools</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgba(38,27,18,0.28)] transition-opacity duration-200 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center sm:p-6">
          <Dialog.Popup finalFocus={() => returnFocus()} className="plate-framed flex max-h-[min(760px,calc(100dvh-24px))] w-full max-w-[760px] flex-col overflow-hidden outline-none transition-[opacity,translate] duration-200 ease-calm data-ending-style:translate-y-[4px] data-ending-style:opacity-0 data-starting-style:translate-y-[4px] data-starting-style:opacity-0">
            <div className="flex items-start justify-between gap-4 border-b border-line-strong px-5 pt-5 pb-4 sm:px-7">
              <div className="flex flex-col gap-1">
                <Dialog.Title className="m-0 font-display text-[28px] leading-[1.1] font-semibold text-ink">Compare pools</Dialog.Title>
                <Dialog.Description className="m-0 text-[14.5px] text-ink-soft">
                  Where a token’s liquidity and volume sit: Meteora against Raydium, Orca and the rest.
                </Dialog.Description>
              </div>
              <Dialog.Close aria-label="Close" className={buttonClass.icon}>
                <X aria-hidden className="size-4" />
              </Dialog.Close>
            </div>

            <div className="flex flex-col gap-2.5 px-5 py-4 sm:px-7">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <form className="flex min-w-0 flex-1 gap-2" onSubmit={(event) => { event.preventDefault(); void compare(mint); }} noValidate>
                  <label className="sr-only" htmlFor="compare-mint">Token mint address</label>
                  <input
                    id="compare-mint"
                    value={mint}
                    onChange={(event) => {
                      setMint(event.target.value);
                      // The error belonged to the submitted text; editing it clears the invalid state at once.
                      if (state.status === "invalid") setState({ status: "idle" });
                    }}
                    placeholder="Paste a token mint"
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
                    {state.status === "loading" ? "Loading…" : "Compare"}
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
                A mint is a token’s address on Solana. Paste one, or pick a token, to load its top pools from CoinGecko.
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
                  <div className="progress-line" role="progressbar" aria-label="Loading pools" />
                  <p className="m-0 text-[14.5px] text-ink-soft">Loading the top pools…</p>
                </div>
              )}
              {state.status === "error" && (
                <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="m-0 min-w-0 text-[14.5px] leading-[1.5] text-ink">
                    Couldn’t load these pools. <span className="text-ink-soft">{state.error}</span>
                  </p>
                  <button type="button" className={clsx(buttonClass.secondary, "gap-1.5")} onClick={() => void compare(state.query)}>
                    <RotateCw aria-hidden className="size-3.5" />
                    Retry
                  </button>
                </div>
              )}
              {state.status === "done" && rows.length === 0 && (
                <p className="m-0 mt-3 text-[14.5px] leading-[1.5] text-ink">
                  No Solana pools list this token on CoinGecko yet. <span className="text-ink-soft">Check the mint, or try a preset.</span>
                </p>
              )}
              {state.status === "done" && rows.length > 0 && (
                <div className="mt-4 flex flex-col gap-4">
                  <div className="grid grid-cols-2 border-y border-line-strong">
                    <Share label="Meteora" rows={meteora} total={totalLiquidity} className="border-r border-line" />
                    <Share label="Other venues" rows={others} total={totalLiquidity} />
                  </div>
                  <div
                    role="region"
                    aria-label={`Pools for ${symbolFor(state.query) ?? "this mint"}`}
                    tabIndex={0}
                    className="scroll-quiet -mx-1 overflow-x-auto px-1 focus-visible:-outline-offset-2"
                  >
                    <table className="num w-full min-w-[520px] border-collapse text-[14.5px]">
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
                  <div className="flex flex-col gap-1">
                    <p className="m-0 font-mono text-[12px] break-all text-muted select-all">{state.data.endpoint}</p>
                    <p className="num m-0 text-[12.5px] text-muted">Fetched {utc(Date.parse(state.data.fetchedAt) / 1000)}</p>
                    <CoinGeckoCredit />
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
