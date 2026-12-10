"use client";

import { Switch } from "@base-ui/react/switch";
import { Lock } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { SlideOver } from "./evidence-drawer";
import type { Overview, Policy, Position } from "./types";
import { buttonClass, fetchJson, StatusPill } from "./ui";

type Field = {
  key: keyof Policy;
  label: string;
  unit: string;
  // Display value ← stored value, and back. Only the cooldown is converted (seconds ↔ hours).
  scale?: number;
  integer?: boolean;
};

const groups: { title: string; fields: Field[] }[] = [
  {
    title: "Capital and cost",
    fields: [
      { key: "maxCapitalPerPoolUsd", label: "Capital cap per pool", unit: "$" },
      { key: "minRebalanceIntervalSec", label: "Rebalance cooldown", unit: "h", scale: 3600 },
      { key: "maxSwapCostBps", label: "Max swap cost per rebalance", unit: "bps" },
    ],
  },
  {
    title: "Range",
    fields: [
      { key: "minHalfWidthPct", label: "Narrowest half-width", unit: "%" },
      { key: "maxHalfWidthPct", label: "Widest half-width", unit: "%" },
    ],
  },
  {
    title: "Market hours (stock pools)",
    fields: [
      { key: "preCloseParkMinutes", label: "Park before the close", unit: "min", integer: true },
      { key: "reopenSettleMinutes", label: "Settle after the open", unit: "min", integer: true },
      { key: "maxClosedSpreadPct", label: "Max spread while closed", unit: "%" },
    ],
  },
  {
    title: "Danger exits",
    fields: [
      { key: "maxLiquidityOutflowPct", label: "Liquidity outflow exit", unit: "%" },
      { key: "minDailyVolumeUsd", label: "Minimum 24h volume", unit: "$" },
    ],
  },
];

const fields = groups.flatMap((g) => g.fields);

function toForm(policy: Policy) {
  return Object.fromEntries(fields.map((f) => [f.key, String(Number(policy[f.key]) / (f.scale ?? 1))])) as Record<string, string>;
}

export function PolicyDrawer({ open, onOpenChange, initialPolicy, pools, execution }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPolicy: Policy;
  pools: Position[];
  execution: Overview["execution"];
}) {
  const [policy, setPolicy] = useState(initialPolicy);
  const [form, setForm] = useState(() => toForm(initialPolicy));
  const [allowed, setAllowed] = useState(() => new Set(initialPolicy.allowedPoolAddresses));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function load(next: Policy) {
    setPolicy(next);
    setForm(toForm(next));
    setAllowed(new Set(next.allowedPoolAddresses));
    setError(null);
  }

  // Re-read the stored policy each time the drawer opens, so a CLI or second tab edit is never overwritten blind.
  useEffect(() => {
    if (!open) return;
    let current = true;
    fetchJson<Policy>("/api/policy").then((next) => {
      if (!current) return;
      setPolicy(next);
      setForm(toForm(next));
      setAllowed(new Set(next.allowedPoolAddresses));
    }, () => undefined);
    return () => { current = false; };
  }, [open]);

  async function save() {
    const update: Record<string, unknown> = { allowedPoolAddresses: pools.map((p) => p.address).filter((a) => allowed.has(a)) };
    for (const f of fields) {
      const value = Number(form[f.key]);
      if (form[f.key].trim() === "" || !Number.isFinite(value)) {
        setError(`${f.label} needs a number.`);
        return;
      }
      update[f.key] = f.scale ? Math.round(value * f.scale) : value;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await fetchJson<Policy>("/api/policy", { method: "PUT", body: JSON.stringify(update) });
      load(saved);
      toast.success("Policy saved", { description: "The next check runs under these limits." });
      onOpenChange(false);
    } catch (caught) {
      setError((caught as Error).message);
      toast.error("Policy not saved", { description: (caught as Error).message });
    } finally {
      setSaving(false);
    }
  }

  // Opening discards unsaved edits from the last visit.
  const [seenOpen, setSeenOpen] = useState(open);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) load(policy);
  }

  return (
    <SlideOver
      open={open}
      onOpenChange={onOpenChange}
      eyebrow="Owner policy · every decision reads its limits here"
      title="Policy"
      footer={
        <div className="flex items-center justify-between gap-3">
          <p className="m-0 min-w-0 text-[13px] text-coral" role="alert">{error}</p>
          <div className="flex shrink-0 gap-2">
            <button type="button" className={buttonClass.glass} onClick={() => onOpenChange(false)}>Cancel</button>
            <button type="button" className={buttonClass.primary} onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-3 rounded-[12px] bg-raised p-4 shadow-[inset_0_0_0_1px_var(--color-line)]">
          <div className="flex items-start gap-3">
            <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-amber" />
            <div className="flex flex-col gap-1">
              <span className="text-[15px] font-[480] text-ink">Tokenized stocks live execution: Locked — US-person exclusion</span>
              <span className="text-[13.5px] leading-[1.45] text-ink-soft">
                Backed Finance’s xStocks terms exclude US persons. Stock pools run in replay and simulation only; changing
                this is a code change, not a setting.
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <StatusPill tone={execution.privyConfigured ? "green" : "hollow"}>
              Privy policy signer · {execution.privyConfigured ? "configured, revocable" : "not configured"}
            </StatusPill>
            <StatusPill tone={execution.liveTradingEnabled ? "green" : "hollow"}>
              Live trading · {execution.liveTradingEnabled ? "enabled" : "off"}
            </StatusPill>
          </div>
        </section>

        {groups.map((group) => (
          <fieldset key={group.title} className="m-0 flex flex-col border-0 p-0">
            <legend className="mb-2 p-0 text-[15px] font-[480] text-ink">{group.title}</legend>
            {group.fields.map((f) => (
              <NumberRow
                key={f.key}
                id={`policy-${f.key}`}
                label={f.label}
                unit={f.unit}
                value={form[f.key]}
                step={f.integer ? 1 : "any"}
                onChange={(value) => setForm((prev) => ({ ...prev, [f.key]: value }))}
              />
            ))}
          </fieldset>
        ))}

        <fieldset className="m-0 flex flex-col border-0 p-0">
          <legend className="mb-2 p-0 text-[15px] font-[480] text-ink">
            Allowed pools <span className="num font-[400] text-muted">{allowed.size} of {pools.length}</span>
          </legend>
          {pools.map((p) => (
            <ToggleRow
              key={p.address}
              label={p.name}
              hint={p.assetClass === "tokenized_stock" ? "Sim & Replay only" : p.category === "dead" ? "Dead pool" : undefined}
              checked={allowed.has(p.address)}
              onChange={(checked) => setAllowed((prev) => {
                const next = new Set(prev);
                if (checked) next.add(p.address); else next.delete(p.address);
                return next;
              })}
            />
          ))}
        </fieldset>
      </div>
    </SlideOver>
  );
}

function NumberRow({ id, label, unit, value, step, onChange }: {
  id: string;
  label: string;
  unit: string;
  value: string;
  step: number | "any";
  onChange: (value: string) => void;
}) {
  const prefix = unit === "$";
  return (
    <div className="flex items-center justify-between gap-4 border-t border-line py-2 first-of-type:border-t-0">
      <label htmlFor={id} className="text-[14.5px] text-ink-soft">{label}</label>
      <div className="flex h-11 w-[150px] shrink-0 items-center gap-1.5 rounded-full bg-field px-4 shadow-[inset_0_0_0_1px_var(--color-line-strong)] focus-within:shadow-[inset_0_0_0_2px_var(--color-lilac)] sm:h-10">
        {prefix && <span className="text-[14px] text-muted">$</span>}
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={0}
          step={step}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="num w-full min-w-0 bg-transparent text-right text-[15px] text-ink outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        {!prefix && <span className="text-[13px] text-muted">{unit}</span>}
      </div>
    </div>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint?: ReactNode; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 border-t border-line py-1.5 first-of-type:border-t-0">
      <span className="flex min-w-0 flex-col">
        <span className="text-[14.5px] text-ink">{label}</span>
        {hint && <span className="text-[12px] text-muted">{hint}</span>}
      </span>
      <Switch.Root
        checked={checked}
        onCheckedChange={onChange}
        className="relative flex h-6 w-10 shrink-0 cursor-pointer rounded-full bg-glass p-0.5 shadow-[inset_0_0_0_1px_var(--color-line-strong)] transition-colors duration-300 ease-calm data-checked:bg-green/80"
      >
        <Switch.Thumb className="size-5 rounded-full bg-ink transition-transform duration-300 ease-calm data-checked:translate-x-4" />
      </Switch.Root>
    </label>
  );
}
