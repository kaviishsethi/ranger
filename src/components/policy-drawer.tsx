"use client";

import clsx from "clsx";
import { RotateCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";
import { POLICY_BOUNDS, type BoundedPolicyField } from "@/lib/policy-bounds";
import { SlideOver } from "./slide-over";
import type { PolicyPatch } from "@/lib/types";
import type { Overview, Policy, Position } from "./types";
import { buttonClass, Disclosure, fetchJson, FetchError, StatusDot, SwitchControl } from "./ui";

type Field = {
  key: BoundedPolicyField;
  label: string;
  unit: string;
  hint?: string;
  // Display value ← stored value, and back. Only the cooldown is converted (seconds ↔ hours).
  scale?: number;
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
      { key: "preCloseParkMinutes", label: "Park before the close", unit: "min", hint: "Minutes before the NYSE close to widen or withdraw." },
      { key: "reopenSettleMinutes", label: "Settle after the open", unit: "min", hint: "Minutes after the open before re-entering." },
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
const fieldByKey = new Map(fields.map((f) => [f.key, f]));

interface Form { numbers: Record<string, string>; allowTokenizedStocksLive: boolean; allowed: string[] }

function toForm(policy: Policy): Form {
  return {
    numbers: Object.fromEntries(fields.map((f) => [f.key, String(Number(policy[f.key]) / (f.scale ?? 1))])),
    allowTokenizedStocksLive: policy.allowTokenizedStocksLive,
    allowed: [...policy.allowedPoolAddresses].sort(),
  };
}

const same = (a: Form, b: Form) => JSON.stringify(a) === JSON.stringify(b);

const bounds = (key: BoundedPolicyField) => POLICY_BOUNDS[key] as readonly [number, number, boolean?];
/** Integer fields typed in their stored unit; the cooldown is typed in hours and rounded to seconds on save. */
const wholeNumber = (f: Field) => Boolean(bounds(f.key)[2]) && f.scale === undefined;

const fmt = (value: number, unit: string) =>
  unit === "$" ? `$${value.toLocaleString("en-US")}` : `${value.toLocaleString("en-US")}${unit === "%" ? "%" : ` ${unit}`}`;

/** The allowed range in the field's own unit, as the operator types it. */
function boundsMessage(f: Field) {
  const [min, max] = bounds(f.key);
  const scale = f.scale ?? 1;
  return `Enter ${wholeNumber(f) ? "a whole number" : "a number"} from ${fmt(min / scale, f.unit)} to ${fmt(max / scale, f.unit)}.`;
}

/** Inline checks that mirror the server's bounds, plus the one cross-field rule. */
function validate(form: Form): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const text = form.numbers[f.key].trim();
    const value = Number(text) * (f.scale ?? 1);
    const [min, max] = bounds(f.key);
    if (text === "" || !Number.isFinite(value) || value < min || value > max || (wholeNumber(f) && !Number.isInteger(value))) {
      errors[f.key] = boundsMessage(f);
    }
  }
  const lo = Number(form.numbers.minHalfWidthPct);
  const hi = Number(form.numbers.maxHalfWidthPct);
  if (!errors.minHalfWidthPct && !errors.maxHalfWidthPct && lo > hi) {
    errors.maxHalfWidthPct = `Must be at least the narrowest half-width (${fmt(lo, "%")}).`;
  }
  return errors;
}

/** A server rejection for one field, shown only while the field still holds the values that were rejected. */
interface ServerError { text: string; when: Record<string, string> }

/** A 400 from the server names the field first ("maxSwapCostBps must be…"); attach it to that field. */
function fieldFromServer(message: string, submitted: Form): { key: string; error: ServerError } | null {
  const pick = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, submitted.numbers[k]]));
  if (message.startsWith("minHalfWidthPct must be no greater")) {
    return {
      key: "maxHalfWidthPct",
      error: { text: "Must be at least the narrowest half-width.", when: pick(["minHalfWidthPct", "maxHalfWidthPct"]) },
    };
  }
  const key = message.split(" ")[0];
  const f = fieldByKey.get(key as BoundedPolicyField);
  return f ? { key, error: { text: boundsMessage(f), when: pick([key]) } } : null;
}

const stillHolds = (error: ServerError, form: Form) => Object.entries(error.when).every(([k, v]) => form.numbers[k] === v);

/**
 * Field-by-field merge of a server answer into the draft. A field still equal to `from` (untouched since that copy)
 * adopts the server's value; a field the operator edited keeps the edit. Each pool's switch is its own field, so a
 * pool another operator turned off stays off unless this operator flipped that same pool. Used for a fresh read
 * (from = the previous base) and for a save's answer (from = what was submitted).
 */
function rebase(current: Form, from: Form, saved: Form): Form {
  const pools = [...new Set([...current.allowed, ...from.allowed, ...saved.allowed])];
  const untouched = (address: string) => current.allowed.includes(address) === from.allowed.includes(address);
  return {
    numbers: Object.fromEntries(fields.map((f) => [
      f.key,
      current.numbers[f.key] === from.numbers[f.key] ? saved.numbers[f.key] : current.numbers[f.key],
    ])),
    allowTokenizedStocksLive: current.allowTokenizedStocksLive === from.allowTokenizedStocksLive
      ? saved.allowTokenizedStocksLive : current.allowTokenizedStocksLive,
    allowed: pools.filter((a) => (untouched(a) ? saved : current).allowed.includes(a)).sort(),
  };
}

/** Pool switches in three short groups, so no view shows eleven peer switches at once. */
function poolGroups(pools: Position[]) {
  return [
    { label: "Crypto pools", pools: pools.filter((p) => p.category !== "dead" && p.assetClass === "crypto") },
    { label: "Tokenized equities", pools: pools.filter((p) => p.category !== "dead" && p.assetClass === "tokenized_stock") },
    { label: "Exited / thin pools", pools: pools.filter((p) => p.category === "dead") },
  ].filter((group) => group.pools.length > 0);
}

export function PolicyDrawer({ open, onOpenChange, onSaved, initialPolicy, pools, execution, executionLabel, fallbackFocus }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  initialPolicy: Policy;
  pools: Position[];
  execution: Overview["execution"];
  executionLabel: string;
  fallbackFocus?: RefObject<HTMLElement | null>;
}) {
  // `base` is the last policy read from or written to the server; `form` is the draft. Edits survive closing the
  // drawer; a fresh read only replaces the fields the operator has not touched.
  const [base, setBase] = useState(() => toForm(initialPolicy));
  const [form, setForm] = useState(base);
  const [activeProfiles, setActiveProfiles] = useState(initialPolicy.strategyProfiles ?? {});
  const [reverting, setReverting] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [load, setLoad] = useState<{ status: "idle" | "loading" | "error"; message?: string }>({ status: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, ServerError>>({});
  const reader = useRef<AbortController | null>(null);
  // One operation sequence for reads and writes: every GET and PUT takes a ticket, and a read answers only if no
  // newer operation started. A read also waits for any save in flight, so the two never overlap.
  const op = useRef(0);
  const pendingSave = useRef<Promise<unknown> | null>(null);
  // Counts openings, so a save that lands after a close-and-reopen never closes the reopened drawer.
  const opened = useRef(0);
  const latest = useRef({ base, form });
  useEffect(() => {
    latest.current = { base, form };
  });

  const dirty = !same(form, base);
  const liveServerErrors = Object.fromEntries(
    Object.entries(serverErrors).filter(([, e]) => stillHolds(e, form)).map(([key, e]) => [key, e.text]),
  );
  const errors = { ...liveServerErrors, ...validate(form) };
  const invalid = Object.keys(errors).length > 0;

  /** The one read path: a new read cancels the previous one, closing the drawer cancels it, and a save outranks it. */
  async function read() {
    reader.current?.abort();
    const controller = new AbortController();
    reader.current = controller;
    // Only the current reader may report; a superseded one leaves the newer read's status alone.
    const settle = (next: typeof load) => { if (reader.current === controller) setLoad(next); };
    setLoad({ status: "loading" });
    try {
      await pendingSave.current?.catch(() => undefined);
      if (controller.signal.aborted) return settle({ status: "idle" });
      const id = ++op.current;
      const next = await fetchJson<Policy>("/api/policy", { signal: controller.signal });
      if (controller.signal.aborted || id !== op.current) return settle({ status: "idle" });
      const fresh = toForm(next);
      const previous = latest.current.base;
      setBase(fresh);
      setActiveProfiles(next.strategyProfiles ?? {});
      // Field by field, at arrival time: untouched fields take the stored value, edited ones keep the edit.
      setForm((draft) => rebase(draft, previous, fresh));
      settle({ status: "idle" });
    } catch (caught) {
      settle(controller.signal.aborted ? { status: "idle" } : { status: "error", message: (caught as Error).message });
    }
  }

  // Re-read the stored policy each time the drawer opens, so a CLI or second-tab edit is never overwritten blind.
  useEffect(() => {
    if (!open) return;
    opened.current += 1;
    // Syncing with the server is the effect's job; the read marks itself loading before its request goes out.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
    return () => reader.current?.abort();
    // Opening is the only trigger; `read` reads everything else through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A server error hides itself once its field changes (see `stillHolds`), so editing needs no bookkeeping.
  function edit(change: (prev: Form) => Form) {
    setForm(change);
    setError(null);
  }

  async function save() {
    if (invalid) {
      const first = fields.find((f) => errors[f.key]);
      if (first) document.getElementById(`policy-${first.key}`)?.focus();
      setError("Fix the highlighted field before saving.");
      return;
    }
    const submitted = form;
    // Send only what changed, so a field edited elsewhere since this read is not overwritten. Pools travel as
    // per-pool deltas that the server applies to its latest list, never as a whole list that could undo another save.
    const patch: PolicyPatch = {};
    for (const f of fields) {
      if (submitted.numbers[f.key] !== base.numbers[f.key]) {
        const value = Number(submitted.numbers[f.key]);
        patch[f.key] = f.scale ? Math.round(value * f.scale) : value;
      }
    }
    if (submitted.allowTokenizedStocksLive !== base.allowTokenizedStocksLive) patch.allowTokenizedStocksLive = submitted.allowTokenizedStocksLive;
    const add = submitted.allowed.filter((a) => !base.allowed.includes(a));
    const remove = base.allowed.filter((a) => !submitted.allowed.includes(a));
    if (add.length) patch.allowedPoolsAdd = add;
    if (remove.length) patch.allowedPoolsRemove = remove;
    setSaving(true);
    setError(null);
    setServerErrors({});
    // The save outranks any read in flight: cancel it, and take the newest ticket.
    reader.current?.abort();
    op.current += 1;
    const session = opened.current;
    const work = fetchJson<Policy>("/api/policy", { method: "PUT", body: JSON.stringify(patch) });
    pendingSave.current = work;
    try {
      const returned = await work;
      const saved = toForm(returned);
      const next = rebase(latest.current.form, submitted, saved);
      setBase(saved);
      setActiveProfiles(returned.strategyProfiles ?? {});
      setForm(next);
      onSaved();
      if (same(next, saved)) {
        toast.success("Policy saved", { description: "The next check runs under these limits." });
        if (session === opened.current) onOpenChange(false);
      } else {
        toast.success("Policy saved", { description: "Edits made while saving are still unsaved." });
      }
    } catch (caught) {
      const message = (caught as Error).message;
      const field = caught instanceof FetchError && caught.status === 400 ? fieldFromServer(message, submitted) : null;
      // Attach the rejection only if the operator has not already changed that field since submitting. If they
      // have, the rejection describes a value no longer on screen: say so plainly instead of repeating it.
      if (field && stillHolds(field.error, latest.current.form)) {
        setServerErrors({ [field.key]: field.error });
        document.getElementById(`policy-${field.key}`)?.focus();
        setError("Not saved. Fix the highlighted field; your other edits are kept.");
      } else if (field) {
        setError("An earlier save did not complete before your latest edit. Review and save again.");
      } else {
        setError(`Not saved: ${message} Your edits are kept; try Save again.`);
      }
    } finally {
      if (pendingSave.current === work) pendingSave.current = null;
      setSaving(false);
    }
  }

  async function revertProfile(poolAddress: string, proposalId: string, scorecardSha256: string, poolName: string) {
    if (reverting) return;
    setReverting(poolAddress);
    try {
      const result = await fetchJson<{ policy: Policy }>("/api/strategist/apply", {
        method: "POST",
        body: JSON.stringify({ poolAddress, proposalId, scorecardSha256, action: "remove" }),
      });
      setActiveProfiles(result.policy.strategyProfiles ?? {});
      onSaved();
      toast.success(`Reverted ${poolName} to base policy`);
    } catch (caught) {
      toast.error("Could not revert profile", { description: (caught as Error).message });
    } finally {
      setReverting(null);
    }
  }

  const allowedCount = form.allowed.length;
  const profileEntries = Object.entries(activeProfiles);

  return (
    <SlideOver
      open={open}
      onOpenChange={onOpenChange}
      fallbackFocus={fallbackFocus}
      title="Policy"
      subtitle="Every decision reads its limits here. Saved limits apply from the next check."
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-[14px]">
            {error && <p className="m-0 basis-full text-coral" role="alert">{error}</p>}
            {dirty ? (
              <>
                <span className="text-ink-soft">Unsaved changes</span>
                <button
                  type="button"
                  className={clsx(buttonClass.link, "inline-flex min-h-11 items-center px-1 disabled:cursor-not-allowed disabled:text-ink-soft disabled:no-underline")}
                  disabled={saving}
                  onClick={() => { setForm(base); setError(null); setServerErrors({}); }}
                >
                  Reset
                </button>
              </>
            ) : !error && <span className="text-muted">No changes</span>}
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" className={buttonClass.secondary} onClick={() => onOpenChange(false)}>{dirty ? "Close" : "Cancel"}</button>
            <button
              type="button"
              className={buttonClass.primary}
              onClick={() => void save()}
              disabled={saving || load.status === "loading" || !dirty}
              data-pending={saving || load.status === "loading" || undefined}
              aria-busy={saving || load.status === "loading" || undefined}
            >
              {saving ? "Saving…" : load.status === "loading" ? "Loading…" : "Save"}
            </button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-7">
        {load.status === "error" && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#e2bdb3] bg-rose-wash px-4 py-3">
            <p className="m-0 min-w-0 text-[14.5px] leading-[1.45] text-ink">
              Couldn’t read the stored policy. Showing the last copy this page saw. <span className="text-ink-soft">{load.message}</span>
            </p>
            <button type="button" className={clsx(buttonClass.secondary, "gap-1.5")} onClick={() => void read()}>
              <RotateCw aria-hidden className="size-3.5" />
              Retry
            </button>
          </div>
        )}

        <section aria-labelledby="policy-execution" className="flex flex-col">
          <h3 id="policy-execution" className="m-0 mb-1.5 font-display text-[22px] leading-[1.2] font-semibold text-ink">Execution</h3>
          <StatusRow label="Mode">
            <StatusDot tone={execution.liveTradingEnabled && execution.privyConfigured ? "sage" : "hollow"}>{executionLabel}</StatusDot>
          </StatusRow>
          <StatusRow label="Privy policy signer">
            <StatusDot tone={execution.privyConfigured ? "sage" : "hollow"}>{execution.privyConfigured ? "Configured, revocable" : "Not configured"}</StatusDot>
          </StatusRow>
          <StatusRow label="Live trading">
            <StatusDot tone={execution.liveTradingEnabled ? "sage" : "hollow"}>{execution.liveTradingEnabled ? "Enabled (signing only, no broadcast)" : "Off (unsigned proposals)"}</StatusDot>
          </StatusRow>
          <ToggleRow
            label="Allow tokenized-stock proposals"
            hint="Off pauses tokenized-stock transaction proposals."
            checked={form.allowTokenizedStocksLive}
            onChange={(checked) => edit((prev) => ({ ...prev, allowTokenizedStocksLive: checked }))}
          />
        </section>

        {profileEntries.length > 0 && (
          <section aria-labelledby="policy-profiles" className="flex flex-col">
            <h3 id="policy-profiles" className="m-0 mb-1.5 font-display text-[22px] leading-[1.2] font-semibold text-ink">
              Verified strategist overrides
            </h3>
            {profileEntries.map(([poolAddress, profile]) => {
              const poolName = pools.find((p) => p.address === poolAddress)?.name ?? poolAddress.slice(0, 8);
              return (
                <div key={poolAddress} className={clsx(rowClass, "flex-wrap sm:flex-nowrap")}>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-[15px] font-semibold text-ink">{poolName}</span>
                    <span className="text-[13px] leading-[1.4] text-muted">
                      {profile.title} · sha256 {profile.scorecardSha256.slice(0, 10)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={buttonClass.secondary}
                    disabled={reverting !== null}
                    onClick={() => void revertProfile(poolAddress, profile.proposalId, profile.scorecardSha256, poolName)}
                  >
                    {reverting === poolAddress ? "Reverting…" : "Revert"}
                  </button>
                </div>
              );
            })}
          </section>
        )}

        {groups.map((group) => (
          <fieldset key={group.title} className="m-0 flex flex-col border-0 p-0">
            <legend className="mb-1.5 p-0 font-display text-[22px] leading-[1.2] font-semibold text-ink">{group.title}</legend>
            {group.fields.map((f) => (
              <NumberRow
                key={f.key}
                id={`policy-${f.key}`}
                label={f.label}
                hint={f.hint}
                unit={f.unit}
                value={form.numbers[f.key]}
                error={errors[f.key]}
                step={wholeNumber(f) ? 1 : "any"}
                onChange={(value) => edit((prev) => ({ ...prev, numbers: { ...prev.numbers, [f.key]: value } }))}
              />
            ))}
          </fieldset>
        ))}

        <section aria-labelledby="policy-pools" className="flex flex-col">
          <h3 id="policy-pools" className="m-0 mb-1.5 flex flex-wrap items-baseline gap-x-2 font-display text-[22px] leading-[1.2] font-semibold text-ink">
            Allowed pools
            <span className="num font-sans text-[14px] font-normal text-ink-soft">{allowedCount} of {pools.length} enabled</span>
          </h3>
          {poolGroups(pools).map((group) => {
            const on = group.pools.filter((p) => form.allowed.includes(p.address)).length;
            return (
              <Disclosure
                key={group.label}
                className="border-t border-line"
                summary={<>{group.label} ({group.pools.length}) <span className="num font-normal text-ink-soft">· {on} on</span></>}
              >
                <div className="flex flex-col pb-1 pl-6">
                  {group.pools.map((p) => (
                    <ToggleRow
                      key={p.address}
                      label={p.name}
                      hint={!form.allowTokenizedStocksLive && p.assetClass === "tokenized_stock" ? "Proposals paused" : p.category === "dead" ? "Dead pool" : undefined}
                      checked={form.allowed.includes(p.address)}
                      onChange={(checked) => edit((prev) => ({
                        ...prev,
                        allowed: (checked ? [...prev.allowed, p.address] : prev.allowed.filter((a) => a !== p.address)).sort(),
                      }))}
                    />
                  ))}
                </div>
              </Disclosure>
            );
          })}
        </section>
      </div>
    </SlideOver>
  );
}

const rowClass = "flex min-h-12 items-center justify-between gap-4 border-t border-line py-2.5";

function StatusRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={rowClass}>
      <span className="text-[15px] text-ink-soft">{label}</span>
      {children}
    </div>
  );
}

function NumberRow({ id, label, hint, unit, value, error, step, onChange }: {
  id: string;
  label: string;
  hint?: string;
  unit: string;
  value: string;
  error?: string;
  step: number | "any";
  onChange: (value: string) => void;
}) {
  const prefix = unit === "$";
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  // The input fills the whole 148×44 box, so any pixel of it focuses the field; the unit is a pointer-transparent
  // overlay inside the input's own padding.
  const pad = prefix ? "pl-7 pr-3" : unit.length > 1 ? "pl-3 pr-12" : "pl-3 pr-8";
  return (
    <div className={clsx(rowClass, "flex-wrap sm:flex-nowrap")}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="text-[15px] text-ink">{label}</label>
        {hint && <span id={`${id}-hint`} className="text-[13px] leading-[1.4] text-muted">{hint}</span>}
        {error && <span id={`${id}-error`} className="text-[13px] leading-[1.4] font-semibold text-coral">{error}</span>}
      </span>
      <div className="relative h-11 w-[148px] shrink-0">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          step={step}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={described}
          onChange={(event) => onChange(event.target.value)}
          className={clsx(
            "num block h-11 w-full rounded-[6px] border bg-raised text-right text-[15.5px] text-ink outline-none transition-[border-color,box-shadow] duration-200 ease-calm",
            "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
            pad,
            // An invalid field keeps its rose border; focus adds a 2px rose ring so focus never disappears into the error.
            error
              ? "border-coral focus:shadow-[0_0_0_2px_var(--color-coral)]"
              : "border-line-strong focus:border-ink focus:shadow-[0_0_0_1px_var(--color-ink)]",
          )}
        />
        <span
          aria-hidden
          className={clsx(
            "pointer-events-none absolute inset-y-0 flex items-center text-field-muted",
            prefix ? "left-3 text-[14.5px]" : "right-3 text-[13.5px]",
          )}
        >
          {unit}
        </span>
      </div>
    </div>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint?: ReactNode; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className={clsx(rowClass, "cursor-pointer")}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[15px] text-ink">{label}</span>
        {hint && <span className="text-[13px] leading-[1.4] text-muted">{hint}</span>}
      </span>
      <SwitchControl checked={checked} onCheckedChange={onChange} />
    </label>
  );
}
