"use client";

import { Dialog } from "@base-ui/react/dialog";
import clsx from "clsx";
import { X } from "lucide-react";
import { useState } from "react";
import { usdCompact, utc } from "@/lib/format";
import { buttonClass, chipClass, CoinGeckoCredit, Eyebrow, fetchJson } from "./ui";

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

export function ComparePoolsDialog() {
  const [mint, setMint] = useState("");
  const [state, setState] = useState<{ status: "idle" | "loading" | "error" | "done"; mint?: string; error?: string; data?: DiscoverPayload }>({ status: "idle" });

  async function compare(target: string) {
    const trimmed = target.trim();
    if (!trimmed) return;
    setMint(trimmed);
    setState({ status: "loading", mint: trimmed });
    try {
      const data = await fetchJson<DiscoverPayload>(`/api/pools/discover?mint=${encodeURIComponent(trimmed)}`);
      setState({ status: "done", mint: trimmed, data });
    } catch (error) {
      setState({ status: "error", mint: trimmed, error: (error as Error).message });
    }
  }

  const rows = state.data ? toRows(state.data) : [];
  const sum = (list: Row[], pick: (r: Row) => number) => list.reduce((total, r) => total + pick(r), 0);
  const meteora = rows.filter((r) => r.meteora);
  const others = rows.filter((r) => !r.meteora);
  const totalLiquidity = sum(rows, (r) => r.liquidityUsd);

  return (
    <Dialog.Root>
      <Dialog.Trigger className={buttonClass.glass}>Compare pools</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-ground/40 backdrop-blur-[20px] transition-opacity duration-300 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center sm:p-6">
          <Dialog.Popup className="scroll-quiet flex max-h-[min(760px,calc(100dvh-24px))] w-full max-w-[760px] flex-col overflow-hidden rounded-[12px] bg-raised shadow-[inset_0_0_0_1px_var(--color-line-strong)] outline-none transition-[opacity,translate] duration-300 ease-calm data-ending-style:translate-y-[5px] data-ending-style:opacity-0 data-starting-style:translate-y-[5px] data-starting-style:opacity-0">
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 pt-5 pb-4 sm:px-6">
              <div className="flex flex-col gap-1">
                <Dialog.Title className="m-0 text-[20px] font-[480] tracking-[0.02em] text-ink">Compare pools</Dialog.Title>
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
                  <button key={p.symbol} type="button" className={chipClass(state.mint === p.mint)} aria-pressed={state.mint === p.mint} onClick={() => void compare(p.mint)}>
                    {p.symbol}
                  </button>
                ))}
              </div>
              <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void compare(mint); }}>
                <label className="sr-only" htmlFor="compare-mint">Token mint address</label>
                <input
                  id="compare-mint"
                  value={mint}
                  onChange={(event) => setMint(event.target.value)}
                  placeholder="Any Solana token mint"
                  spellCheck={false}
                  autoComplete="off"
                  className="h-11 min-w-0 flex-1 rounded-full bg-field px-4 font-mono text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] outline-none placeholder:font-sans placeholder:text-[15px] placeholder:text-muted focus:shadow-[inset_0_0_0_2px_var(--color-lilac)] sm:h-10"
                />
                <button type="submit" className={buttonClass.glass} disabled={state.status === "loading" || !mint.trim()}>
                  Compare
                </button>
              </form>
            </div>

            <div className="scroll-quiet min-h-[160px] flex-1 overflow-y-auto border-t border-line px-5 py-4 sm:px-6">
              {state.status === "idle" && <p className="text-[15px] text-muted">Pick a token to load its top Solana pools from CoinGecko.</p>}
              {state.status === "loading" && <p className="text-[15px] text-muted">Loading top pools…</p>}
              {state.status === "error" && <p className="text-[15px] text-coral">{state.error}</p>}
              {state.status === "done" && state.data && (
                <div className="flex flex-col gap-4">
                  <div className="grid grid-cols-2 gap-3">
                    <Share label="Meteora" rows={meteora} total={totalLiquidity} />
                    <Share label="Other venues" rows={others} total={totalLiquidity} />
                  </div>
                  <div className="scroll-quiet -mx-1 overflow-x-auto px-1">
                    <table className="num w-full min-w-[520px] border-collapse text-[14px]">
                      <thead>
                        <tr className="text-left text-[12px] tracking-[0.02em] text-muted">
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
                    <p className="font-mono text-[11.5px] break-all text-muted select-all">{state.data.endpoint}</p>
                    <p className="num text-[12px] text-muted">Fetched {utc(Date.parse(state.data.fetchedAt) / 1000)}</p>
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
    <div className="rounded-[12px] bg-panel px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-line)]">
      <Eyebrow>{label} · {rows.length} pools</Eyebrow>
      <div className="num mt-1 text-[21px] tracking-[0.02em] text-ink">{usdCompact(liquidity)}</div>
      <div className="num text-[13px] text-ink-soft">
        {total > 0 ? `${((100 * liquidity) / total).toFixed(1)}% of listed liquidity` : "—"} · {usdCompact(volume)} 24h
      </div>
    </div>
  );
}
