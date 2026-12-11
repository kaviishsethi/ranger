"use client";

import clsx from "clsx";
import { ArrowLeft, Check, ChevronRight, Copy } from "lucide-react";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { halfWidthPctOf } from "@/engine/lp-math";
import { binSpan, evidenceLabel, evidenceValue, prettyReason, price, usd, utc } from "@/lib/format";
import { ActionBadge, actionLabel, OutcomeBadge, receiptKind } from "./receipt-meta";
import { SlideOver } from "./slide-over";
import type { Receipt } from "./types";
import { buttonClass, CoinGeckoCredit, fetchJson, fieldClass, StatusDot, Tag, type Tone } from "./ui";

export function EvidenceDrawer({ receipt, poolName, onClose, fallbackFocus }: {
  receipt: Receipt | null;
  poolName: string;
  /** Called with the closing receipt's source: a backtest receipt closes back to the Scorecard it came from. */
  onClose: (source: Receipt["source"]) => void;
  fallbackFocus?: RefObject<HTMLElement | null>;
}) {
  // Keep the last receipt on screen while the drawer animates out.
  const [shown, setShown] = useState(receipt);
  if (receipt && receipt !== shown) setShown(receipt);
  const r = receipt ?? shown;
  return (
    <SlideOver
      open={receipt !== null}
      onOpenChange={(open) => { if (!open && r) onClose(r.source); }}
      fallbackFocus={fallbackFocus}
      title={poolName || "Decision"}
      subtitle={r ? (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <ActionBadge kind={r.action.kind} />
          <span className="num">
            {receiptKind(r)} · <span className="whitespace-nowrap">{utc(r.ts)}</span>
          </span>
        </span>
      ) : undefined}
    >
      {r && <EvidenceBody key={`${r.source}:${r.id}`} receipt={r} onBack={() => onClose(r.source)} />}
    </SlideOver>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-line-strong pt-6 first:border-t-0 first:pt-0">
      <h3 className="m-0 text-[22px] leading-[1.18] font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 flex flex-col border-y border-line">
      {rows.map(([label, value]) => (
        <div key={label} className="grid grid-cols-[minmax(0,150px)_1fr] gap-3 border-t border-line py-2.5 text-[14px] first:border-t-0">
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

type Evidence = Receipt["evidence"][number];

/**
 * Evidence in three themes, so a receipt reads as three short lists rather than one long one. Repeated sources of
 * one kind (several CoinGecko insights) share a single entry. An unknown kind joins the last group.
 */
const evidenceGroups = [
  { title: "Pool & market state", labels: ["pool_config_and_plan", "pool_metadata", "liquidity_events"] },
  { title: "Pricing & volatility", labels: ["ohlcv_hour", "ohlcv_hour_usd", "last_observed_hour", "insight"] },
  { title: "Execution & reference", labels: ["trades", "equity_reference", "route_quote"] },
];

function groupEvidence(evidence: Evidence[]) {
  const byLabel = new Map<string, Evidence[]>();
  for (const item of evidence) byLabel.set(item.label, [...(byLabel.get(item.label) ?? []), item]);
  const known = new Set(evidenceGroups.flatMap((g) => g.labels));
  return evidenceGroups.map((group, index) => ({
    title: group.title,
    entries: [...byLabel].filter(([label]) => group.labels.includes(label) || (index === evidenceGroups.length - 1 && !known.has(label)))
      .map(([, items]) => items),
  })).filter((group) => group.entries.length > 0);
}

function EvidenceEntry({ items }: { items: Evidence[] }) {
  const [first] = items;
  return (
    <details className="group border-t border-line first:border-t-0">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2.5 text-[14px] transition-colors duration-200 ease-calm hover:bg-wash focus-visible:-outline-offset-2">
        <span className="flex min-w-0 items-center gap-2.5">
          <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-soft transition-transform duration-200 ease-calm group-open:rotate-90" />
          <span className="font-semibold text-ink">
            {evidenceTitle[first.label] ?? first.label.replaceAll("_", " ")}
            {items.length > 1 && <span className="num font-normal text-ink-soft"> ({items.length})</span>}
          </span>
          <span className="text-ink-soft">{sourceName[first.source]}</span>
        </span>
        <span className="num shrink-0 font-mono text-[12px] text-muted">{utc(first.ts).slice(5)}</span>
      </summary>
      <div className="flex flex-col gap-4 pb-4 pl-[26px]">
        {items.map((item, index) => (
          <div key={index} className={clsx("flex flex-col gap-3", index > 0 && "border-t border-line-strong pt-3")}>
            {items.length > 1 && <span className="num font-mono text-[12px] text-muted">{index + 1} of {items.length} · {utc(item.ts)}</span>}
            <dl className="m-0 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
              {Object.entries(item.values).map(([key, value]) => {
                const text = evidenceValue(key, value);
                // Prose (fee sources) takes a full row instead of wrapping in a half-width cell.
                const long = text.length > 18;
                return (
                  <div key={key} className={clsx("flex border-t border-line py-1.5 text-[14px]", long ? "flex-col gap-0.5 sm:col-span-2" : "items-baseline justify-between gap-3")}>
                    <dt className="shrink-0 text-ink-soft">{evidenceLabel(key)}</dt>
                    <dd className={clsx("num m-0 min-w-0 break-words text-ink", !long && "text-right")}>{text}</dd>
                  </div>
                );
              })}
            </dl>
            <details className="group/raw border-t border-line">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[13px] font-semibold text-link transition-colors duration-200 hover:text-link-hover sm:min-h-9">
                <ChevronRight aria-hidden className="size-3.5 transition-transform duration-200 group-open/raw:rotate-90" />
                Endpoint and raw values
              </summary>
              <div className="flex flex-col gap-2 pb-1">
                <code className="block font-mono text-[12px] leading-[1.5] break-all text-ink-soft select-all">{item.endpoint}</code>
                <span className="num font-mono text-[12px] text-muted">fetched {item.fetchedAt}</span>
                <pre className="scroll-quiet m-0 overflow-x-auto py-1 font-mono text-[12px] leading-[1.5] text-ink-soft">{JSON.stringify(item.values, null, 2)}</pre>
              </div>
            </details>
          </div>
        ))}
      </div>
    </details>
  );
}

function EvidenceBody({ receipt: r, onBack }: { receipt: Receipt; onBack: () => void }) {
  const action = r.action;
  // At most four figures open the receipt; identifiers live in the footer.
  const metrics: [string, ReactNode][] = [];
  const ranged = "lowerBinId" in action;
  if (ranged) {
    metrics.push(
      ["Capital", usd(action.capitalUsd)],
      ["Price range", `${price(action.lowerPrice)} to ${price(action.upperPrice)}`],
      ["Bins & width", `${binSpan(action.lowerBinId, action.upperBinId)} · ±${halfWidthPctOf(action.lowerPrice, action.upperPrice).toFixed(1)}%`],
    );
  } else if ("capitalUsd" in action) {
    metrics.push([r.source === "runtime" ? "Proposed withdrawal" : "Capital withdrawn", usd(action.capitalUsd)]);
  }
  metrics.push(["Estimated equity", usd(r.equityUsd)]);

  return (
    <div className="flex flex-col gap-7">
      {r.source === "replay" && (
        <div className="-mb-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[10px] border border-line-strong bg-sage-wash px-4 py-3">
          <p className="m-0 min-w-0 flex-1 basis-[22ch] text-[14px] leading-[1.45] text-ink">
            Simulated using historical pool data.
          </p>
          <button type="button" className={clsx(buttonClass.secondary, "gap-1.5")} onClick={onBack}>
            <ArrowLeft aria-hidden className="size-4" />
            Back to backtests
          </button>
        </div>
      )}

      <Section title={r.source === "runtime" ? "Proposed action" : "Decision"}>
        <p className="m-0 max-w-[62ch] text-[16px] leading-[1.55] text-ink">{prettyReason(r.reason)}</p>
        <Rows rows={metrics} />
        {ranged && (
          <p className="m-0 max-w-[62ch] text-[13px] leading-[1.45] text-muted">
            Bins are Meteora’s fixed price steps the liquidity covers; width (±%) is how far each edge sits from the range’s centre.
          </p>
        )}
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
        {groupEvidence(r.evidence).map((group) => (
          <div key={group.title} className="flex flex-col gap-1.5">
            <h4 className="m-0 text-[13px] font-semibold tracking-[0.06em] text-ink-soft uppercase">{group.title}</h4>
            <div className="flex flex-col border-y border-line">
              {group.entries.map((items) => <EvidenceEntry key={items[0].label} items={items} />)}
            </div>
          </div>
        ))}
        <CoinGeckoCredit extra={<> · Pool configuration from Meteora · NYSE reference bars from Yahoo Finance</>} />
      </Section>

      {r.source === "runtime" && r.proposal && <ProposalSection proposal={r.proposal} />}

      <MemoSection memo={r.memo} txHash={r.txHash} />

      <p className="m-0 border-t border-line pt-4 text-[12px] leading-[1.5] text-muted">
        Decision ID <span className="font-mono break-all text-ink-soft select-all">{r.id}</span>
      </p>
    </div>
  );
}

type Proposal = NonNullable<Extract<Receipt, { source: "runtime" }>["proposal"]>;

const proposalStatus: Record<Proposal["status"], { label: string; tone: Tone }> = {
  unsigned: { label: "Ready for the owner wallet to sign", tone: "sage" },
  incomplete: { label: "Incomplete", tone: "hollow" },
  memo_only: { label: "Memo only", tone: "neutral" },
};

const legName: Record<Proposal["transactions"][number]["kind"], string> = { meteora: "Meteora", jupiter: "Jupiter", memo: "Memo" };

/**
 * The Solana transactions behind a mainnet decision, in signing order. Each leg copies as base64, exactly as built,
 * so a wallet or an inspector can decode and sign the same bytes. Only the first leg is preflighted: later legs can
 * depend on accounts the earlier ones create.
 */
function ProposalSection({ proposal }: { proposal: Proposal }) {
  const count = proposal.transactions.length;
  const signed = count > 0 && proposal.transactions.every((tx) => tx.signedBase64Tx);
  const status = signed ? { label: "Signed by the Privy policy signer", tone: "sage" as Tone } : proposalStatus[proposal.status];
  return (
    <Section title={count ? `Solana transactions · ${count}` : "Solana transactions"}>
      <StatusDot tone={status.tone} colored={status.tone === "sage"}>{status.label}</StatusDot>
      {proposal.message && (
        <p className="m-0 max-w-[62ch] rounded-[10px] border border-line bg-wash px-3.5 py-2.5 text-[14px] leading-[1.5] text-ink-soft">
          {proposal.message.replace("receipt memos", "memos")}
        </p>
      )}
      {count > 0 && <ol className="m-0 flex list-none flex-col border-y border-line p-0">
        {proposal.transactions.map((tx, i) => {
          const signed = Boolean(tx.signedBase64Tx);
          return (
            <li key={i} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-line py-3 first:border-t-0">
              <div className="flex min-w-0 flex-1 basis-[24ch] flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="num font-mono text-[12px] text-muted">{i + 1}.</span>
                  <span className="text-[15px] font-semibold text-ink">{legName[tx.kind]}</span>
                  <Tag tone={signed ? "plain" : "amber"}>{signed ? "Signed" : "Unsigned"}</Tag>
                </span>
                <span className="text-[14px] leading-[1.45] text-ink">{tx.summary}</span>
                <span className="num text-[13px] text-ink-soft">
                  {tx.instructionsCount} {tx.instructionsCount === 1 ? "instruction" : "instructions"}
                  {tx.simulation && (
                    <span className={tx.simulation.err ? "text-coral" : "text-green"}>
                      {" "}· RPC preflight {tx.simulation.err ? "failed" : "passed"}
                      {tx.simulation.unitsConsumed !== undefined && ` · ${tx.simulation.unitsConsumed.toLocaleString("en-US")} CU`}
                    </span>
                  )}
                </span>
              </div>
              <CopyButton text={tx.signedBase64Tx ?? tx.base64Tx} label={`Copy base64 of transaction ${i + 1}, ${legName[tx.kind]}`}>
                Copy base64
              </CopyButton>
            </li>
          );
        })}
      </ol>}
    </Section>
  );
}

/** One-click copy whose icon and label confirm the copy for a moment; the accessible name says so too. */
function CopyButton({ text, label, compact, children }: { text: string; label: string; compact?: boolean; children: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      className={clsx(buttonClass.secondary, "min-h-11 px-3")}
      aria-label={copied ? `${label}: copied` : label}
    >
      {copied ? <Check aria-hidden className="size-4 text-green" /> : <Copy aria-hidden className="size-4" />}
      <span className={clsx(compact && "max-sm:sr-only")}>{copied ? "Copied" : children}</span>
    </button>
  );
}

interface VerifyResult {
  parsed: { version: string; poolPrefix: string; action: string; ts: number; range: { lowerBinId: number; upperBinId: number } | null; code: string; sha8: string | null };
  onchain: { signature: string; found: boolean; slot: number | null; memos: string[] } | null;
  verified: boolean | null;
}

function MemoSection({ memo, txHash }: { memo: string; txHash?: string }) {
  const [signature, setSignature] = useState(txHash ?? "");
  const [state, setState] = useState<{ status: "idle" | "loading" | "done" | "error"; result?: VerifyResult; error?: string }>({ status: "idle" });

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
    <Section title="Solana memo">
      <div className="flex items-start justify-between gap-3 border-y border-line py-3">
        <code className="min-w-0 flex-1 py-1.5 font-mono text-[12px] leading-[1.55] break-all text-ink select-all">{memo}</code>
        <CopyButton text={memo} label="Copy memo" compact>Copy</CopyButton>
      </div>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
        <label className="sr-only" htmlFor="memo-signature">Transaction signature (optional)</label>
        <input
          id="memo-signature"
          value={signature}
          onChange={(event) => setSignature(event.target.value)}
          placeholder="Transaction signature (optional)"
          spellCheck={false}
          autoComplete="off"
          className={clsx(fieldClass, "flex-1 font-mono text-[12px] placeholder:font-sans placeholder:text-[14px]")}
        />
        <button
          type="submit"
          className={buttonClass.secondary}
          disabled={state.status === "loading"}
          aria-busy={state.status === "loading" || undefined}
        >
          {state.status === "loading" ? "Checking…" : signature.trim() ? "Verify onchain" : "Parse memo"}
        </button>
      </form>
      {state.status === "error" && <p className="m-0 text-[14px] text-coral" role="alert">{state.error}</p>}
      {parsed && (
        <div className="flex flex-col gap-3">
          {state.result?.verified !== null && state.result?.verified !== undefined && (
            <StatusDot tone={state.result.verified ? "sage" : "rose"} colored>
              {state.result.verified ? "Memo found in this transaction" : "Memo not found in this transaction"}
            </StatusDot>
          )}
          <Rows
            rows={[
              ["Version", parsed.version],
              ["Pool prefix", <span key="p" className="font-mono text-[13px]">{parsed.poolPrefix}</span>],
              ["Action", actionLabel(parsed.action)],
              ["Timestamp", <span key="t" className="font-mono text-[13px]">{utc(parsed.ts)}</span>],
              ["Bins", parsed.range ? binSpan(parsed.range.lowerBinId, parsed.range.upperBinId) : "—"],
              ["Rule", parsed.code],
              ["Decision hash", parsed.sha8 ? <span key="h" className="font-mono text-[13px]">{parsed.sha8}</span> : "— (backtest memo, not hashed)"],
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
