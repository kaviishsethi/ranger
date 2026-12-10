"use client";

import { Switch } from "@base-ui/react/switch";
import clsx from "clsx";
import { RotateCw } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { SlideOver } from "./evidence-drawer";
import type { Overview, Policy, Position } from "./types";
import { buttonClass, chipClass, fetchJson, StatusDot } from "./ui";

type Field = {
  key: keyof Policy;
  label: string;
  unit: string;
  hint?: string;
  // Display value ← stored value, and back. Only the cooldown is converted (seconds ↔ hours).
  scale?: number;
  integer?: boolean;
};

const groups: { title: string; fields: Field[] }[] = [
  {
    title: "Capital and cost",
    fields: [
      { key: "maxCapitalPerPoolUsd", label: "Capital cap per pool", unit: "$" },
      { key: "minRebalanceIntervalSec", label: "Rebalance cooldown", unit: "h", scale: 3600, hint: "Shortest gap between two recenters of one pool." },
      { key: "maxSwapCostBps", label: "Max swap cost per rebalance", unit: "bps", hint: "Costlier recenters are skipped and logged as a policy skip." },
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
      { key: "preCloseParkMinutes", label: "Park before the close", unit: "min", integer: true, hint: "Minutes before the NYSE close to widen or withdraw." },
      { key: "reopenSettleMinutes", label: "Settle after the open", unit: "min", integer: true, hint: "Minutes after the open before re-entering." },
      { key: "maxClosedSpreadPct", label: "Max spread while closed", unit: "%", hint: "Exit when the pool drifts this far from the last close." },
    ],
  },
  {
    title: "Danger exits",
    fields: [
      { key: "maxLiquidityOutflowPct", label: "Liquidity outflow exit", unit: "%", hint: "Net liquidity removed in the window that triggers an exit." },
      { key: "minDailyVolumeUsd", label: "Minimum 24h volume", unit: "$" },
    ],
  },
];

const fields = groups.flatMap((g) => g.fields);

interface Form { numbers: Record<string, string>; allowTokenizedStocksLive: boolean; allowed: string[] }

function toForm(policy: Policy): Form {
  return {
    numbers: Object.fromEntries(fields.map((f) => [f.key, String(Number(policy[f.key]) / (f.scale ?? 1))])),
    allowTokenizedStocksLive: policy.allowTokenizedStocksLive,
    allowed: [...policy.allowedPoolAddresses].sort(),
  };
}

const same = (a: Form, b: Form) => JSON.stringify(a) === JSON.stringify(b);

export function PolicyDrawer({ open, onOpenChange, onSaved, initialPolicy, pools, execution }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  initialPolicy: Policy;
  pools: Position[];
  execution: Overview["execution"];
}) {
  // `stored` is the last policy read from or written to the server; `form` is the draft. Edits survive closing the
  // drawer and are never overwritten by a background read: the operator resets them explicitly.
  const [stored, setStored] = useState(() => toForm(initialPolicy));
  const [form, setForm] = useState(stored);
  const [saving, setSaving] = useState(false);
  const [loadState, setLoadState] = useState<{ status: "idle" | "error"; message?: string }>({ status: "idle" });
  const [error, setError] = useState<string | null>(null);
  const dirty = !same(form, stored);

  const reload = useCallback(() => {
    let current = true;
    fetchJson<Policy>("/api/policy").then((next) => {
      if (!current) return;
      const fresh = toForm(next);
      setStored(fresh);
      // Functional update: compares against the draft at arrival time, so typing during the read is kept.
      setForm((draft) => (same(draft, stored) ? fresh : draft));
      setLoadState({ status: "idle" });
    }, (caught: Error) => {
      if (current) setLoadState({ status: "error", message: caught.message });
    });
    return () => { current = false; };
  }, [stored]);

  // Re-read the stored policy each time the drawer opens, so a CLI or second-tab edit is never overwritten blind.
  useEffect(() => {
    if (!open) return;
    return reload();
    // Only the open transition triggers a read; `reload` changes with every stored policy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function save() {
    const update: Record<string, unknown> = {
      allowedPoolAddresses: pools.map((p) => p.address).filter((a) => form.allowed.includes(a)),
      allowTokenizedStocksLive: form.allowTokenizedStocksLive,
    };
    for (const f of fields) {
      const value = Number(form.numbers[f.key]);
      if (form.numbers[f.key].trim() === "" || !Number.isFinite(value) || value < 0) {
        setError(`${f.label} needs a number of zero or more.`);
        document.getElementById(`policy-${f.key}`)?.focus();
        return;
      }
      update[f.key] = f.scale ? Math.round(value * f.scale) : value;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = toForm(await fetchJson<Policy>("/api/policy", { method: "PUT", body: JSON.stringify(update) }));
      setStored(saved);
      setForm(saved);
      onSaved();
      toast.success("Policy saved", { description: "The next check runs under these limits." });
      onOpenChange(false);
    } catch (caught) {
      setError(`Not saved: ${(caught as Error).message} Your edits are kept; try Save again.`);
    } finally {
      setSaving(false);
    }
  }

  const allowedCount = form.allowed.length;

  return (
    <SlideOver
      open={open}
      onOpenChange={onOpenChange}
      title="Policy"
      subtitle="Every decision reads its limits here. Saved limits apply from the next check."
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3 text-[13px]">
            {error ? <p className="m-0 text-coral" role="alert">{error}</p>
              : dirty ? (
                <>
                  <span className="text-ink-soft">Unsaved changes</span>
                  <button type="button" className="min-h-11 cursor-pointer text-link underline decoration-1 underline-offset-4 hover:text-lilac sm:min-h-0" onClick={() => { setForm(stored); setError(null); }}>
                    Reset
                  </button>
                </>
              ) : <span className="text-muted">No changes</span>}
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" className={buttonClass.glass} onClick={() => onOpenChange(false)}>{dirty ? "Close" : "Cancel"}</button>
            <button type="button" className={buttonClass.primary} onClick={() => void save()} disabled={saving || !dirty}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-7">
        {loadState.status === "error" && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-coral/10 px-4 py-3 shadow-[inset_0_0_0_1px_rgba(236,154,154,0.32)]">
            <p className="m-0 min-w-0 text-[14px] leading-[1.45] text-ink">
              Couldn’t read the stored policy. Showing the last copy this page saw. <span className="text-ink-soft">{loadState.message}</span>
            </p>
            <button type="button" className={clsx(chipClass(false), "gap-1.5")} onClick={() => reload()}>
              <RotateCw aria-hidden className="size-3.5" />
              Retry
            </button>
          </div>
        )}

        <section aria-labelledby="policy-execution" className="flex flex-col">
          <h3 id="policy-execution" className="m-0 mb-1 text-[15px] font-[480] text-ink">Execution</h3>
          <StatusRow label="Privy policy signer">
            <StatusDot tone={execution.privyConfigured ? "green" : "hollow"}>{execution.privyConfigured ? "Configured, revocable" : "Not configured"}</StatusDot>
          </StatusRow>
          <StatusRow label="Live trading">
            <StatusDot tone={execution.liveTradingEnabled ? "green" : "hollow"}>{execution.liveTradingEnabled ? "Enabled" : "Off"}</StatusDot>
          </StatusRow>
          <ToggleRow
            label="Allow tokenized stocks in live and propose"
            hint="Off keeps stock pools to simulation and replay."
            checked={form.allowTokenizedStocksLive}
            onChange={(checked) => setForm((prev) => ({ ...prev, allowTokenizedStocksLive: checked }))}
          />
        </section>

        {groups.map((group) => (
          <fieldset key={group.title} className="m-0 flex flex-col border-0 p-0">
            <legend className="mb-1 p-0 text-[15px] font-[480] text-ink">{group.title}</legend>
            {group.fields.map((f) => (
              <NumberRow
                key={f.key}
                id={`policy-${f.key}`}
                label={f.label}
                hint={f.hint}
                unit={f.unit}
                value={form.numbers[f.key]}
                step={f.integer ? 1 : "any"}
                onChange={(value) => setForm((prev) => ({ ...prev, numbers: { ...prev.numbers, [f.key]: value } }))}
              />
            ))}
          </fieldset>
        ))}

        <fieldset className="m-0 flex flex-col border-0 p-0">
          <legend className="mb-1 p-0 text-[15px] font-[480] text-ink">
            Allowed pools <span className="num font-[400] text-ink-soft">{allowedCount} of {pools.length}</span>
          </legend>
          {pools.map((p) => (
            <ToggleRow
              key={p.address}
              label={p.name}
              hint={!form.allowTokenizedStocksLive && p.assetClass === "tokenized_stock" ? "Sim and replay only" : p.category === "dead" ? "Dead pool" : undefined}
              checked={form.allowed.includes(p.address)}
              onChange={(checked) => setForm((prev) => ({
                ...prev,
                allowed: (checked ? [...prev.allowed, p.address] : prev.allowed.filter((a) => a !== p.address)).sort(),
              }))}
            />
          ))}
        </fieldset>
      </div>
    </SlideOver>
  );
}

const rowClass = "flex min-h-11 items-center justify-between gap-4 border-t border-line py-2";

function StatusRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={rowClass}>
      <span className="text-[14.5px] text-ink-soft">{label}</span>
      {children}
    </div>
  );
}

function NumberRow({ id, label, hint, unit, value, step, onChange }: {
  id: string;
  label: string;
  hint?: string;
  unit: string;
  value: string;
  step: number | "any";
  onChange: (value: string) => void;
}) {
  const prefix = unit === "$";
  return (
    <div className={rowClass}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={id} className="text-[14.5px] text-ink-soft">{label}</label>
        {hint && <span id={`${id}-hint`} className="text-[12.5px] leading-[1.4] text-muted">{hint}</span>}
      </span>
      <div className="flex h-11 w-[132px] shrink-0 items-center gap-1.5 rounded-[8px] bg-field px-3 shadow-[inset_0_0_0_1px_var(--color-line-strong)] transition-shadow duration-200 ease-calm focus-within:shadow-[inset_0_0_0_2px_var(--color-lilac)] sm:h-10">
        {prefix && <span className="text-[14px] text-field-muted">$</span>}
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={0}
          step={step}
          value={value}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(event) => onChange(event.target.value)}
          className="num w-full min-w-0 bg-transparent text-right text-[15px] text-ink outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        {!prefix && <span className="text-[13px] text-field-muted">{unit}</span>}
      </div>
    </div>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint?: ReactNode; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className={clsx(rowClass, "cursor-pointer")}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[14.5px] text-ink">{label}</span>
        {hint && <span className="text-[12.5px] leading-[1.4] text-muted">{hint}</span>}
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
