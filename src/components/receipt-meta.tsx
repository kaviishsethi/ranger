import clsx from "clsx";
import { usd } from "@/lib/format";
import type { AuditEntry, Receipt } from "./types";
import type { Tone } from "./ui";

export const actionMeta: Record<Receipt["action"]["kind"], { label: string; tone: Tone }> = {
  open: { label: "open", tone: "green" },
  recenter: { label: "recenter", tone: "lilac" },
  widen_pre_close: { label: "widen_pre_close", tone: "amber" },
  park_weekend: { label: "park_weekend", tone: "amber" },
  reenter_open: { label: "reenter_open", tone: "lilac" },
  exit_danger: { label: "exit_danger", tone: "coral" },
  skip_policy: { label: "skip_policy", tone: "hollow" },
  hold: { label: "hold", tone: "neutral" },
  close: { label: "close", tone: "neutral" },
};

const auditText: Record<AuditEntry["label"], string> = {
  gap_avoided: "Gap avoided",
  helpful_exit: "Helpful exit",
  helpful_recenter: "Helpful recenter",
  false_exit: "False exit",
  churn_loss: "Churn",
};

export function OutcomeBadge({ audit }: { audit: AuditEntry }) {
  const good = audit.benefitUsd >= 0;
  return (
    <span
      className={clsx(
        "num inline-flex h-6 shrink-0 items-center rounded-[4px] px-2 text-[12.5px] whitespace-nowrap",
        good ? "bg-green/12 text-green" : "bg-coral/12 text-coral",
      )}
    >
      {auditText[audit.label]} {usd(audit.benefitUsd, { signed: true })}
    </span>
  );
}
