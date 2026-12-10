"use client";

import { Dialog } from "@base-ui/react/dialog";
import clsx from "clsx";
import { Check, ChevronRight, Copy, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { halfWidthPctOf } from "@/engine/lp-math";
import { binSpan, evidenceLabel, evidenceValue, prettyReason, price, usd, utc } from "@/lib/format";
import { ActionBadge, actionLabel, OutcomeBadge } from "./receipt-meta";
import type { Receipt } from "./types";
import { buttonClass, CoinGeckoCredit, fetchJson, fieldClass, StatusPill } from "./ui";

/** Slide-over shell shared by the evidence and policy drawers: 20px blur scrim, raised panel from the right. */
export function SlideOver({ open, onOpenChange, title, subtitle, children, footer }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-ground/40 backdrop-blur-[20px] transition-opacity duration-500 ease-sheet data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex justify-end p-0 sm:p-3">
          <Dialog.Popup className="flex h-full w-full flex-col overflow-hidden bg-panel shadow-[inset_0_0_0_1px_var(--color-line)] outline-none transition-[translate,opacity] duration-500 ease-sheet data-ending-style:translate-x-[calc(100%+16px)] data-starting-style:translate-x-[calc(100%+16px)] sm:max-w-[600px] sm:rounded-[12px]">
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 pt-5 pb-4 sm:px-6">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Dialog.Title className="m-0 text-[20px] leading-[1.25] font-[480] tracking-[0.01em] text-ink">{title}</Dialog.Title>
                {subtitle && <Dialog.Description render={<div />} className="m-0 text-[13.5px] leading-[1.45] text-ink-soft">{subtitle}</Dialog.Description>}
              </div>
              <Dialog.Close aria-label="Close" className={buttonClass.icon}>
                <X aria-hidden className="size-4" />
              </Dialog.Close>
            </div>
            <div className="scroll-quiet flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">{children}</div>
            {footer && <div className="border-t border-line px-5 py-4 sm:px-6">{footer}</div>}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function EvidenceDrawer({ receipt, poolName, onClose }: { receipt: Receipt | null; poolName: string; onClose: () => void }) {
  // Keep the last receipt on screen while the drawer animates out.
  const [shown, setShown] = useState(receipt);
  if (receipt && receipt !== shown) setShown(receipt);
  const r = receipt ?? shown;
  return (
    <SlideOver
      open={receipt !== null}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={poolName || "Receipt"}
      subtitle={r ? (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <ActionBadge kind={r.action.kind} />
          <span className="num">{r.source === "replay" ? "Replay receipt" : `Live check · ${r.mode}`} · {utc(r.ts)}</span>
        </span>
      ) : undefined}
    >
      {r && <EvidenceBody key={`${r.source}:${r.id}`} receipt={r} />}
    </SlideOver>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-5 first:border-t-0 first:pt-0">
      <h3 className="m-0 text-[15px] font-[480] text-ink">{title}</h3>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 flex flex-col">
      {rows.map(([label, value]) => (
        <div key={label} className="grid grid-cols-[minmax(0,150px)_1fr] gap-3 border-t border-line py-2 text-[14px] first:border-t-0">
          <dt className="text-ink-soft">{label}</dt>
          <dd className="num m-0 min-w-0 break-words text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const sourceName: Record<Receipt["evidence"][number]["source"], string> = {
  coingecko: "CoinGecko",
  meteora: "Meteora",
  yahoo_finance: "Yahoo Finance",
  pyth: "Pyth",
  jupiter: "Jupiter",
};

const evidenceTitle: Record<string, string> = {
  pool_config_and_plan: "Pool configuration and range plan",
  liquidity_events: "Liquidity events",
  ohlcv_hour: "Hourly candle",
  trades: "Recent trades",
  equity_reference: "NYSE reference price",
  pool_metadata: "Pool metadata",
  route_quote: "Route quote",
  ohlcv_hour_usd: "Hourly candle in USD",
  last_observed_hour: "Last observed hour",
  insight: "CoinGecko insight",
};

function EvidenceBody({ receipt: r }: { receipt: Receipt }) {
  const action = r.action;
  const metrics: [string, ReactNode][] = [];
  if ("lowerBinId" in action) {
    metrics.push(
      ["Capital", usd(action.capitalUsd)],
      ["Price range", `${price(action.lowerPrice)} – ${price(action.upperPrice)}`],
      ["Range half-width", `±${halfWidthPctOf(action.lowerPrice, action.upperPrice).toFixed(1)}%`],
      ["Bins", binSpan(action.lowerBinId, action.upperBinId)],
    );
  } else if ("capitalUsd" in action) {
    metrics.push(["Capital withdrawn", usd(action.capitalUsd)]);
  }
  metrics.push(["Equity after step", usd(r.equityUsd)], ["Receipt", <span key="id" className="break-all">{r.id}</span>]);

  return (
    <div className="flex flex-col gap-6">
      <Section title="Decision">
        <p className="m-0 max-w-[62ch] text-[16px] leading-[1.5] text-ink">{prettyReason(r.reason)}</p>
        <Rows rows={metrics} />
      </Section>

      {r.audit && (
        <Section title="Post-hoc audit">
          <div><OutcomeBadge audit={r.audit} /></div>
          <Rows
            rows={[
              ["Horizon", `${r.audit.horizonHours} h`],
              ["Actual change", usd(r.audit.actualDeltaUsd, { signed: true })],
              ["If it had held", usd(r.audit.counterfactualDeltaUsd, { signed: true })],
              ["Benefit", <span key="b" className={r.audit.benefitUsd >= 0 ? "text-green" : "text-coral"}>{usd(r.audit.benefitUsd, { signed: true })}</span>],
            ]}
          />
        </Section>
      )}

      <Section title={`Evidence · ${r.evidence.length} ${r.evidence.length === 1 ? "source" : "sources"}`}>
        <div className="flex flex-col border-y border-line">
          {r.evidence.map((item, index) => (
            <details key={`${item.label}-${index}`} className="group border-t border-line first:border-t-0">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2.5 text-[14px] transition-colors duration-200 ease-calm hover:text-ink focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
                <span className="flex min-w-0 items-center gap-2.5">
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-soft transition-transform duration-200 ease-calm group-open:rotate-90" />
                  <span className="text-ink">{evidenceTitle[item.label] ?? item.label.replaceAll("_", " ")}</span>
                  <span className="text-ink-soft">{sourceName[item.source]}</span>
                </span>
                <span className="num shrink-0 text-[12.5px] text-muted">{utc(item.ts).slice(5)}</span>
              </summary>
              <div className="flex flex-col gap-3 pb-4 pl-[26px]">
                <dl className="m-0 grid grid-cols-1 gap-x-5 sm:grid-cols-2">
                  {Object.entries(item.values).map(([key, value]) => {
                    const text = evidenceValue(key, value);
                    // Prose (fee sources) takes a full row instead of wrapping in a half-width cell.
                    const long = text.length > 18;
                    return (
                      <div key={key} className={clsx("flex border-t border-line py-1.5 text-[13.5px]", long ? "flex-col gap-0.5 sm:col-span-2" : "items-baseline justify-between gap-3")}>
                        <dt className="shrink-0 text-ink-soft">{evidenceLabel(key)}</dt>
                        <dd className={clsx("num m-0 min-w-0 break-words text-ink", !long && "text-right")}>{text}</dd>
                      </div>
                    );
                  })}
                </dl>
                <details className="group/raw">
                  <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[13px] text-link transition-colors duration-200 hover:text-lilac sm:min-h-8 [&::-webkit-details-marker]:hidden">
                    <ChevronRight aria-hidden className="size-3.5 transition-transform duration-200 group-open/raw:rotate-90" />
                    Endpoint and raw values
                  </summary>
                  <div className="mt-2 flex flex-col gap-2 rounded-[8px] bg-ground p-3 shadow-[inset_0_0_0_1px_var(--color-line)]">
                    <code className="block font-mono text-[12px] leading-[1.5] break-all text-ink-soft select-all">{item.endpoint}</code>
                    <span className="num font-mono text-[12px] text-muted">fetched {item.fetchedAt}</span>
                    <pre className="scroll-quiet m-0 overflow-x-auto font-mono text-[12px] leading-[1.5] text-ink-soft">{JSON.stringify(item.values, null, 2)}</pre>
                  </div>
                </details>
              </div>
            </details>
          ))}
        </div>
        <CoinGeckoCredit extra={<> · Pool configuration from Meteora · NYSE reference bars from Yahoo Finance</>} />
      </Section>

      {r.source === "runtime" && r.proposal && (
        <Section title="Unsigned proposal">
          <Rows
            rows={[
              ["Status", r.proposal.status.replaceAll("_", " ")],
              ...(r.proposal.message ? [["Note", r.proposal.message] as [string, ReactNode]] : []),
              ...r.proposal.transactions.map((tx, i): [string, ReactNode] => [
                `${i + 1}. ${tx.kind}`,
                <span key={i}>
                  {tx.summary} · {tx.instructionsCount} instructions
                  {tx.simulation && <span className={tx.simulation.err ? "text-coral" : "text-green"}> · simulation {tx.simulation.err ? "failed" : "passed"}</span>}
                </span>,
              ]),
            ]}
          />
        </Section>
      )}

      <MemoSection memo={r.memo} txHash={r.txHash} />
    </div>
  );
}

interface VerifyResult {
  parsed: { version: string; poolPrefix: string; action: string; ts: number; range: { lowerBinId: number; upperBinId: number } | null; code: string; sha8: string | null };
  onchain: { signature: string; found: boolean; slot: number | null; memos: string[] } | null;
  verified: boolean | null;
}

function MemoSection({ memo, txHash }: { memo: string; txHash?: string }) {
  const [copied, setCopied] = useState(false);
  const [signature, setSignature] = useState(txHash ?? "");
  const [state, setState] = useState<{ status: "idle" | "loading" | "done" | "error"; result?: VerifyResult; error?: string }>({ status: "idle" });

  async function copy() {
    try {
      await navigator.clipboard.writeText(memo);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  async function verify() {
    setState({ status: "loading" });
    try {
      const body = signature.trim() ? { memo, signature: signature.trim() } : { memo };
      const result = await fetchJson<VerifyResult>("/api/memo/verify", { method: "POST", body: JSON.stringify(body) });
      setState({ status: "done", result });
    } catch (error) {
      setState({ status: "error", error: (error as Error).message });
    }
  }

  const parsed = state.result?.parsed;
  const onchain = state.result?.onchain;
  return (
    <Section title="SPL Memo receipt">
      <div className="flex items-start gap-2 rounded-[8px] bg-ground p-3 shadow-[inset_0_0_0_1px_var(--color-line)]">
        <code className="min-w-0 flex-1 py-1.5 font-mono text-[12.5px] leading-[1.5] break-all text-ink select-all">{memo}</code>
        <button type="button" onClick={() => void copy()} className={clsx(buttonClass.field, "h-9 px-3 sm:h-9")} aria-label="Copy memo">
          {copied ? <Check aria-hidden className="size-4 text-green" /> : <Copy aria-hidden className="size-4" />}
          <span className="max-sm:sr-only">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
        <label className="sr-only" htmlFor="memo-signature">Transaction signature (optional)</label>
        <input
          id="memo-signature"
          value={signature}
          onChange={(event) => setSignature(event.target.value)}
          placeholder="Tx signature (optional)"
          spellCheck={false}
          autoComplete="off"
          className={clsx(fieldClass, "flex-1 font-mono text-[12.5px] placeholder:font-sans placeholder:text-[14px]")}
        />
        <button type="submit" className={buttonClass.field} disabled={state.status === "loading"}>
          {state.status === "loading" ? "Verifying…" : signature.trim() ? "Verify onchain" : "Parse memo"}
        </button>
      </form>
      {state.status === "error" && <p className="m-0 text-[14px] text-coral" role="alert">{state.error}</p>}
      {parsed && (
        <div className="flex flex-col gap-3">
          {state.result?.verified !== null && state.result?.verified !== undefined && (
            <div>
              <StatusPill tone={state.result.verified ? "green" : "coral"}>
                {state.result.verified ? "Memo found in this transaction" : "Memo not found in this transaction"}
              </StatusPill>
            </div>
          )}
          <Rows
            rows={[
              ["Version", parsed.version],
              ["Pool prefix", <span key="p" className="font-mono text-[13px]">{parsed.poolPrefix}</span>],
              ["Action", actionLabel(parsed.action)],
              ["Timestamp", <span key="t" className="font-mono text-[13px]">{utc(parsed.ts)}</span>],
              ["Bins", parsed.range ? binSpan(parsed.range.lowerBinId, parsed.range.upperBinId) : "—"],
              ["Rule", parsed.code],
              ["Receipt hash", parsed.sha8 ? <span key="h" className="font-mono text-[13px]">{parsed.sha8}</span> : "— (replay memo, not hashed)"],
              ...(onchain ? [
                ["Transaction", onchain.found ? `found · slot ${onchain.slot ?? "—"}` : "not found"] as [string, ReactNode],
                ["Memos onchain", onchain.memos.length ? <span key="m" className="font-mono text-[12px] break-all">{onchain.memos.join("\n")}</span> : "none"] as [string, ReactNode],
              ] : []),
            ]}
          />
        </div>
      )}
    </Section>
  );
}
