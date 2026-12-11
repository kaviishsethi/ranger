import clsx from "clsx";
import { halfWidthPctOf } from "@/engine/lp-math";
import { prettyReason, price, usd } from "@/lib/format";
import type { AuditEntry, Receipt } from "./types";
import { StatusDot, type Tone } from "./ui";

type ActionKind = Receipt["action"]["kind"];

/** One vocabulary for actions, shared by Receipts, Evidence, the Scorecard audit and the Positions status column. */
export const actionMeta: Record<ActionKind, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "sage" },
  recenter: { label: "Recenter", tone: "accent" },
  widen_pre_close: { label: "Widen", tone: "amber" },
  park_session: { label: "Session park", tone: "amber" },
  park_weekend: { label: "Park for close", tone: "amber" },
  reenter_open: { label: "Re-enter", tone: "accent" },
  exit_danger: { label: "Exit signal", tone: "rose" },
  skip_policy: { label: "Skipped", tone: "hollow" },
  hold: { label: "Hold", tone: "neutral" },
  close: { label: "Close", tone: "neutral" },
};

export function actionLabel(kind: string) {
  return actionMeta[kind as ActionKind]?.label ?? kind.replaceAll("_", " ");
}

/** How a receipt came to be, in one vocabulary shared by the Receipts list and Evidence. */
export const receiptKind = (receipt: Receipt) =>
  receipt.source === "replay" ? "Backtest" : receipt.mode === "live" ? "Signing mode" : "Proposal";

export function ActionBadge({ kind }: { kind: ActionKind }) {
  const meta = actionMeta[kind];
  return <StatusDot tone={meta.tone} colored>{meta.label}</StatusDot>;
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
    const span = `${price(action.lowerPrice)}–${price(action.upperPrice)}`;
    switch (action.kind) {
      case "open": return `${usd(action.capitalUsd, { whole: true })} across ${span} · ${width}`;
      case "reenter_open": return `Market settled · ${usd(action.capitalUsd, { whole: true })} back across ${span} · ${width}`;
      case "recenter": return `Price left the range · new range ${span} · ${width}`;
      case "widen_pre_close": return `Widen to ${width} ahead of the NYSE close`;
    }
  }
  if (action.kind === "exit_danger") {
    const why = (cause(reason, "): ") ?? cause(reason, "price: "))
      ?.replace(" last regular close while the market is closed", " close, market shut");
    return why ? `${usd(action.capitalUsd, { whole: true })} exit · ${prettyReason(why)}` : prettyReason(reason);
  }
  if (action.kind === "park_session") return prettyReason(reason);
  if (action.kind === "park_weekend") return `${usd(action.capitalUsd, { whole: true })} to idle tokens until the next regular session settles`;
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

/** Post-hoc audit verdict for replay receipts. */
export function OutcomeBadge({ audit }: { audit: AuditEntry }) {
  const good = audit.benefitUsd >= 0;
  return (
    <span
      className={clsx(
        "num inline-flex h-6 shrink-0 items-center rounded-[4px] border px-2 text-[13px] font-semibold whitespace-nowrap",
        good ? "border-green/20 bg-sage-wash text-green-deep" : "border-coral/25 bg-rose-wash text-coral-deep",
      )}
    >
      {auditText[audit.label]} {usd(audit.benefitUsd, { signed: true })}
    </span>
  );
}
