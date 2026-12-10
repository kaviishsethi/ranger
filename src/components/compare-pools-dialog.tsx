"use client";

import { Dialog } from "@base-ui/react/dialog";
import clsx from "clsx";
import { RotateCw, X } from "lucide-react";
import { useRef, useState } from "react";
import { usdCompact, utc } from "@/lib/format";
import { buttonClass, chipClass, CoinGeckoCredit, fetchJson, fieldClass, FigureLabel } from "./ui";

const presets = [
  { symbol: "SOL", mint: "So11111111111111111111111111111111111111112" },
  { symbol: "NVDAx", mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" },
  { symbol: "TSLAx", mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB" },
  { symbol: "cbBTC", mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij" },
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
  | { status: "invalid"; mint: string }
  | { status: "loading"; mint: string }
  | { status: "error"; mint: string; error: string }
  | { status: "done"; mint: string; data: DiscoverPayload };

const labelFor = (mint: string) => presets.find((p) => p.mint === mint)?.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;

export function ComparePoolsDialog() {
  const [mint, setMint] = useState("");
  const [state, setState] = useState<CompareState>({ status: "idle" });
  // Only the newest request may write state: older responses are aborted, and a late one is ignored by sequence.
  const sequence = useRef(0);
  const inflight = useRef<AbortController | null>(null);

  async function compare(target: string) {
    const trimmed = target.trim();
    if (!trimmed) return;
    setMint(trimmed);
    inflight.current?.abort();
    if (!MINT.test(trimmed)) {
      sequence.current += 1;
      setState({ status: "invalid", mint: trimmed });
      return;
    }
    const id = ++sequence.current;
    const controller = new AbortController();
    inflight.current = controller;
    setState({ status: "loading", mint: trimmed });
    try {
      const data = await fetchJson<DiscoverPayload>(`/api/pools/discover?mint=${encodeURIComponent(trimmed)}`, { signal: controller.signal });
      if (id === sequence.current) setState({ status: "done", mint: trimmed, data });
    } catch (error) {
      if (id === sequence.current && !controller.signal.aborted) {
        setState({ status: "error", mint: trimmed, error: (error as Error).message });
      }
    }
  }

  function reset(open: boolean) {
    if (open) return;
    inflight.current?.abort();
    sequence.current += 1;
  }

  const rows = state.status === "done" ? toRows(state.data) : [];
  const sum = (list: Row[], pick: (r: Row) => number) => list.reduce((total, r) => total + pick(r), 0);
  const meteora = rows.filter((r) => r.meteora);
  const others = rows.filter((r) => !r.meteora);
  const totalLiquidity = sum(rows, (r) => r.liquidityUsd);
  const activeMint = state.status === "idle" ? null : state.mint;

  return (
    <Dialog.Root onOpenChange={reset}>
      <Dialog.Trigger className={buttonClass.glass}>Compare pools</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-ground/40 backdrop-blur-[20px] transition-opacity duration-300 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center sm:p-6">
          <Dialog.Popup className="flex max-h-[min(760px,calc(100dvh-24px))] w-full max-w-[760px] flex-col overflow-hidden rounded-[12px] bg-raised shadow-[inset_0_0_0_1px_var(--color-line-strong)] outline-none transition-[opacity,translate] duration-300 ease-calm data-ending-style:translate-y-[5px] data-ending-style:opacity-0 data-starting-style:translate-y-[5px] data-starting-style:opacity-0">
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 pt-5 pb-4 sm:px-6">
              <div className="flex flex-col gap-1">
                <Dialog.Title className="m-0 text-[20px] font-[480] tracking-[0.01em] text-ink">Compare pools</Dialog.Title>
                <Dialog.Description className="m-0 text-[14px] text-ink-soft">
                  Where a token’s liquidity and volume sit: Meteora against Raydium, Orca and the rest.
                </Dialog.Description>
              </div>
              <Dialog.Close aria-label="Close" className={buttonClass.icon}>
                <X aria-hidden className="size-4" />
              </Dialog.Close>
            </div>

            <div className="flex flex-col gap-3 px-5 py-4 sm:px-6">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Token presets">
                {presets.map((p) => (
                  <button key={p.symbol} type="button" className={chipClass(activeMint === p.mint)} aria-pressed={activeMint === p.mint} onClick={() => void compare(p.mint)}>
                    {p.symbol}
                  </button>
                ))}
              </div>
              <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void compare(mint); }} noValidate>
                <label className="sr-only" htmlFor="compare-mint">Token mint address</label>
                <input
                  id="compare-mint"
                  value={mint}
                  onChange={(event) => setMint(event.target.value)}
                  placeholder="Any Solana token mint"
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={state.status === "invalid" || undefined}
                  aria-describedby="compare-status"
                  className={clsx(fieldClass, "flex-1 font-mono text-[13px] placeholder:font-sans placeholder:text-[15px]")}
                />
                <button type="submit" className={buttonClass.field} disabled={state.status === "loading" || !mint.trim()}>
                  {state.status === "loading" ? "Loading…" : "Compare"}
                </button>
              </form>
            </div>

            <div id="compare-status" aria-live="polite" className={clsx(state.status !== "idle" && "scroll-quiet flex-1 overflow-y-auto border-t border-line px-5 py-4 sm:px-6")}>
              {state.status === "idle" && (
                <p className="m-0 px-5 pb-5 text-[14px] text-ink-soft sm:px-6">Pick a token or paste its mint to load its top Solana pools from CoinGecko.</p>
              )}
              {state.status === "invalid" && (
                <p className="m-0 text-[14.5px] leading-[1.5] text-ink">
                  That isn’t a Solana mint address. <span className="text-ink-soft">Mints are 32 to 44 base58 characters, like the presets above.</span>
                </p>
              )}
              {state.status === "loading" && (
                <div className="flex flex-col gap-3">
                  <div className="progress-line" role="progressbar" aria-label={`Loading pools for ${labelFor(state.mint)}`} />
                  <p className="m-0 text-[14.5px] text-ink-soft">Loading top pools for {labelFor(state.mint)}…</p>
                </div>
              )}
              {state.status === "error" && (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
                  <p className="m-0 min-w-0 text-[14.5px] leading-[1.5] text-ink">
                    Couldn’t load pools for {labelFor(state.mint)}. <span className="text-ink-soft">{state.error}</span>
                  </p>
                  <button type="button" className={clsx(chipClass(false), "gap-1.5")} onClick={() => void compare(state.mint)}>
                    <RotateCw aria-hidden className="size-3.5" />
                    Retry
                  </button>
                </div>
              )}
              {state.status === "done" && rows.length === 0 && (
                <p className="m-0 text-[14.5px] leading-[1.5] text-ink">
                  No Solana pools list {labelFor(state.mint)} on CoinGecko yet. <span className="text-ink-soft">Check the mint, or try a preset.</span>
                </p>
              )}
              {state.status === "done" && rows.length > 0 && (
                <div className="flex flex-col gap-4">
                  <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[12px] bg-line p-px">
                    <Share label="Meteora" rows={meteora} total={totalLiquidity} />
                    <Share label="Other venues" rows={others} total={totalLiquidity} />
                  </div>
                  <div className="scroll-quiet -mx-1 overflow-x-auto px-1">
                    <table className="num w-full min-w-[520px] border-collapse text-[14px]">
                      <thead>
                        <tr className="text-left text-[12.5px] text-muted">
                          <th className="py-2 pr-3 font-[400]">Pool</th>
                          <th className="py-2 pr-3 font-[400]">Venue</th>
                          <th className="py-2 pr-3 text-right font-[400]">Liquidity</th>
                          <th className="py-2 text-right font-[400]">24h volume</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr key={r.address} className="border-t border-line">
                            <td className="py-2.5 pr-3 text-ink">{r.name}</td>
                            <td className="py-2.5 pr-3">
                              <span className={clsx("inline-flex items-center gap-2", r.meteora ? "text-ink" : "text-ink-soft")}>
                                <i aria-hidden className={clsx("size-[7px] rounded-full", r.meteora ? "bg-amber" : "bg-line-strong")} />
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

function Share({ label, rows, total }: { label: string; rows: Row[]; total: number }) {
  const liquidity = rows.reduce((sum, r) => sum + r.liquidityUsd, 0);
  const volume = rows.reduce((sum, r) => sum + r.volume24hUsd, 0);
  return (
    <div className="bg-panel px-4 py-3">
      <FigureLabel>{label} · {rows.length} {rows.length === 1 ? "pool" : "pools"}</FigureLabel>
      <div className="num mt-1 text-[21px] tracking-[0.01em] text-ink">{usdCompact(liquidity)}</div>
      <div className="num text-[13px] text-ink-soft">
        {total > 0 ? `${((100 * liquidity) / total).toFixed(1)}% of listed liquidity` : "—"} · {usdCompact(volume)} 24h
      </div>
    </div>
  );
}
