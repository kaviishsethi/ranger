import clsx from "clsx";
import { halfWidthPctOf } from "@/engine/lp-math";
import { binSpan, prettyReason, usd } from "@/lib/format";
import type { AuditEntry, Receipt } from "./types";
import { StatusDot, type Tone } from "./ui";

type ActionKind = Receipt["action"]["kind"];

/** One vocabulary for actions, shared by Receipts, Evidence, the Scorecard audit and the Positions status column. */
export const actionMeta: Record<ActionKind, { label: string; tone: Tone }> = {
  open: { label: "Opened", tone: "sage" },
  recenter: { label: "Recentered", tone: "copper" },
  widen_pre_close: { label: "Widened", tone: "amber" },
  park_weekend: { label: "Parked for close", tone: "amber" },
  reenter_open: { label: "Re-entered", tone: "copper" },
  exit_danger: { label: "Danger exit", tone: "rose" },
  skip_policy: { label: "Policy skip", tone: "hollow" },
  hold: { label: "Held", tone: "neutral" },
  close: { label: "Closed", tone: "neutral" },
};

export function actionLabel(kind: string) {
  return actionMeta[kind as ActionKind]?.label ?? kind.replaceAll("_", " ");
}

/** How a receipt came to be, in one vocabulary shared by the Receipts list and Evidence. */
export const receiptKind = (receipt: Receipt) =>
  receipt.source === "replay" ? "Backtest receipt" : receipt.mode === "live" ? "Mainnet execution" : "Mainnet proposal";

export function ActionBadge({ kind }: { kind: ActionKind }) {
  const meta = actionMeta[kind];
  return <StatusDot tone={meta.tone}>{meta.label}</StatusDot>;
}

/** The text after the engine's first "label: " prefix, which is where the cause lives in exit and skip reasons. */
const cause = (reason: string, marker: string) => {
  const at = reason.indexOf(marker);
  return at < 0 ? null : reason.slice(at + marker.length).trim().replace(/\.$/, "");
};
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A complete one-line summary for the receipt list: amount and range from the structured action, plus the plain cause.
 * The raw reason stays untouched in storage and is shown in full in Evidence.
 */
export function receiptSummary(receipt: Receipt) {
  const { action, reason } = receipt;
  if ("lowerBinId" in action) {
    const width = `±${halfWidthPctOf(action.lowerPrice, action.upperPrice).toFixed(1)}%`;
    const span = `bins ${binSpan(action.lowerBinId, action.upperBinId)}`;
    switch (action.kind) {
      case "open": return `${usd(action.capitalUsd, { whole: true })} across ${span} · ${width}`;
      case "reenter_open": return `Market settled · ${usd(action.capitalUsd, { whole: true })} back across ${span} · ${width}`;
      case "recenter": return `Price left the range · moved to ${span} · ${width}`;
      case "widen_pre_close": return `Widened to ${width} ahead of the NYSE close`;
    }
  }
  if (action.kind === "exit_danger") {
    const why = (cause(reason, "): ") ?? cause(reason, "price: "))
      ?.replace(" last regular close while the market is closed", " close, market shut");
    return why ? `${usd(action.capitalUsd, { whole: true })} withdrawn · ${prettyReason(why)}` : prettyReason(reason);
  }
  if (action.kind === "park_weekend") return `${usd(action.capitalUsd, { whole: true })} to idle tokens until the Monday open settles`;
  if (action.kind === "skip_policy") {
    const why = cause(reason, ", but ");
    return prettyReason(why ? capitalize(why) : reason);
  }
  return prettyReason(reason);
}

export const auditText: Record<AuditEntry["label"], string> = {
  gap_avoided: "Gap avoided",
  helpful_exit: "Helpful exit",
  helpful_recenter: "Helpful recenter",
  false_exit: "False exit",
  churn_loss: "Churn",
};

/** Post-hoc audit verdict on its botanical wash: deep sage 8.6:1 on #e3e9d8, deep rose 7.2:1 on #f4e1dc. */
export function OutcomeBadge({ audit }: { audit: AuditEntry }) {
  const good = audit.benefitUsd >= 0;
  return (
    <span
      className={clsx(
        "num inline-flex h-6 shrink-0 items-center rounded-[4px] border px-2 text-[13px] font-semibold whitespace-nowrap",
        good ? "border-[#b9c8a8] bg-sage-wash text-green-deep" : "border-[#e2bdb3] bg-rose-wash text-coral-deep",
      )}
    >
      {auditText[audit.label]} {usd(audit.benefitUsd, { signed: true })}
    </span>
  );
}
