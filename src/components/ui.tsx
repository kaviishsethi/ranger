// Shared primitives: buttons, segmented bars, status marks, fields, disclosures and the data credit.
import { Switch } from "@base-ui/react/switch";
import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

const base =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-[6px] whitespace-nowrap text-[15px] font-semibold leading-none " +
  "transition-[color,background-color,border-color] duration-200 ease-calm select-none cursor-pointer " +
  "disabled:cursor-not-allowed";

export const buttonClass = {
  /** Burnished copper: the one primary action per screen. Disabled keeps ivory on deep copper (9.2:1). */
  primary: clsx(
    base,
    "btn-primary h-11 px-[18px] sm:h-10 border border-[#592e10] bg-accent text-accent-ink hover:bg-accent-hover active:bg-accent-press",
    "disabled:bg-accent-busy disabled:hover:bg-accent-busy",
  ),
  /** Bordered parchment: secondary actions. Disabled is linen with walnut ink (7.1:1). */
  secondary: clsx(
    base,
    "h-11 px-4 sm:h-10 border border-line-strong bg-raised text-ink hover:bg-panel active:bg-[#dccfae]",
    "disabled:bg-panel disabled:text-ink-soft",
  ),
  icon: clsx(base, "size-11 sm:size-10 border border-line-strong bg-raised text-ink hover:bg-panel active:bg-[#dccfae]"),
  /** Quiet text action: copper link with an underline that sits clear of the descenders. */
  link:
    "cursor-pointer rounded-[2px] text-link underline decoration-1 underline-offset-4 transition-colors duration-200 ease-calm " +
    "hover:text-link-hover",
};

/**
 * Inline arrow action ("Receipts →"). The arrow is inline text so a wrap never strands it. The hit area is the
 * button's own box, 44px tall on touch widths, so neighbours never overlap; space siblings with `gap-4`.
 */
export function ArrowAction({ children, onClick, tone = "link", label, className, ...attributes }: {
  children: ReactNode;
  onClick: () => void;
  tone?: "link" | "rose";
  label?: string;
  className?: string;
  /** Data attributes that let other code find this button again (for example, to return focus to it). */
  [data: `data-${string}`]: string | undefined;
}) {
  return (
    <button
      {...attributes}
      type="button"
      onClick={onClick}
      aria-label={label}
      className={clsx(
        "inline-flex min-h-11 cursor-pointer items-center rounded-[2px] text-left text-[14px] font-semibold",
        "transition-colors duration-200 ease-calm",
        tone === "rose" ? "text-coral hover:text-coral-deep" : "text-link hover:text-link-hover",
        className,
      )}
    >
      <span>
        {children}
        <span aria-hidden>{"\u00a0→"}</span>
      </span>
    </button>
  );
}

/**
 * One decision, up to four options: engraved parchment tabs joined by hairlines. The chosen tab is set in sepia ink
 * with ivory type (15.3:1). Full width on phones, every option at least 44px tall there.
 */
export function Segmented<T extends string>({ label, options, value, onChange, fit, primary }: {
  label: string;
  options: { value: T; label: ReactNode; aria?: string }[];
  value: T;
  onChange: (value: T) => void;
  fit?: boolean;
  primary?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={clsx(
        "flex overflow-hidden rounded-[6px] border border-line-strong bg-raised",
        fit ? "w-fit" : "w-full sm:w-fit",
      )}
    >
      {options.map((o, index) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            aria-label={o.aria}
            data-primary-filter={primary && index === 0 ? "" : undefined}
            onClick={() => onChange(o.value)}
            className={clsx(
              "flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 px-2.5 text-[14px] font-semibold whitespace-nowrap",
              "transition-colors duration-200 ease-calm focus-visible:-outline-offset-4 sm:min-h-9 sm:px-3.5",
              !fit && "flex-1 sm:flex-none",
              index > 0 && "border-l border-line-strong",
              active ? "bg-ink text-raised focus-visible:outline-raised" : "text-ink-soft hover:bg-wash hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export type Tone = "sage" | "copper" | "amber" | "rose" | "neutral" | "hollow";

export const toneDot: Record<Tone, string> = {
  sage: "bg-green",
  copper: "bg-accent",
  amber: "bg-amber",
  rose: "bg-coral-deep",
  neutral: "bg-muted",
  hollow: "bg-transparent ring-1 ring-inset ring-ink-soft",
};

const toneText: Record<Tone, string> = {
  sage: "text-green",
  copper: "text-accent",
  amber: "text-amber",
  rose: "text-coral",
  neutral: "text-ink-soft",
  hollow: "text-ink-soft",
};

/** A dot and a label, no capsule: the only place colour carries meaning in a row. */
export function StatusDot({ tone, children, className, colored }: {
  tone: Tone;
  children: ReactNode;
  className?: string;
  /** Set the label in the tone's ink as well (all tones clear 4.5:1 on ivory and their washes). */
  colored?: boolean;
}) {
  return (
    <span className={clsx("inline-flex shrink-0 items-center gap-2 text-[14px] font-semibold whitespace-nowrap", colored ? toneText[tone] : "text-ink", className)}>
      <i aria-hidden className={clsx("size-[7px] shrink-0 rounded-full", toneDot[tone])} />
      {children}
    </span>
  );
}

/**
 * Hairline field: 6px radius, engraved #7d643c boundary (5.1:1), a 2px sepia ring on focus. An invalid field keeps a
 * rose border, and its focus ring turns rose too, so focus and error both stay visible.
 */
export const fieldClass =
  "h-11 min-w-0 rounded-[6px] border border-line-strong bg-raised px-3.5 text-[15px] text-ink outline-none " +
  "transition-[border-color,box-shadow] duration-200 ease-calm placeholder:text-field-muted " +
  "focus:border-ink focus:shadow-[0_0_0_1px_var(--color-ink)] sm:h-10 " +
  "aria-invalid:border-coral aria-invalid:focus:border-coral aria-invalid:focus:shadow-[0_0_0_2px_var(--color-coral)]";

/** Native select on parchment; pair with <SelectChevron />. */
export const selectClass =
  "h-11 cursor-pointer appearance-none rounded-[6px] border border-line-strong bg-raised pr-10 pl-3.5 text-[15px] font-semibold text-ink " +
  "transition-colors duration-200 ease-calm hover:bg-panel sm:h-10";

export function SelectChevron() {
  return <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-ink-soft" />;
}

/** Small ledger tag (Dead, Stock, Tier, Verdict). */
export function Tag({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "amber" | "sage" | "rose" }) {
  const toneClass = {
    plain: "border-line bg-ground text-ink-soft",
    amber: "border-[#d9c49a] bg-amber-wash text-amber",
    sage: "border-[#b9cbb0] bg-sage-wash text-green-deep",
    rose: "border-[#e2bdb3] bg-rose-wash text-coral-deep",
  }[tone];
  return (
    <span
      className={clsx(
        "inline-flex h-[22px] shrink-0 items-center rounded-[4px] border px-1.5 text-[12.5px] font-semibold leading-none whitespace-nowrap",
        toneClass,
      )}
    >
      {children}
    </span>
  );
}

/** Column label for a figure: small caps rhythm, never placed above a heading. */
export function FigureLabel({ children, className, id }: { children: ReactNode; className?: string; id?: string }) {
  return (
    <div id={id} className={clsx("text-[12px] leading-[1.3] font-semibold tracking-[0.06em] text-muted uppercase", className)}>
      {children}
    </div>
  );
}

/** Hairline disclosure: a copper summary with a turning chevron. */
/**
 * An on/off switch whose hit target is a full 44×44 square; the 40×24 track sits centred inside it, and the focus
 * ring follows the track rather than the invisible square.
 */
export function SwitchControl({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (checked: boolean) => void }) {
  return (
    <Switch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      className="group -my-2.5 -mr-0.5 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none"
    >
      <span className="flex h-6 w-10 rounded-full border border-line-strong bg-panel p-[2px] transition-colors duration-200 ease-calm group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-ink group-data-checked:border-green group-data-checked:bg-green">
        <Switch.Thumb className="size-[18px] rounded-full bg-raised shadow-[0_1px_2px_rgba(38,27,18,0.3)] transition-transform duration-200 ease-calm data-checked:translate-x-4" />
      </span>
    </Switch.Root>
  );
}

export function Disclosure({ summary, children, className, defaultOpen }: {
  summary: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  return (
    <details className={clsx("group", className)} open={defaultOpen}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[2px] text-[14.5px] font-semibold text-link transition-colors duration-200 ease-calm hover:text-link-hover">
        <ChevronDown aria-hidden className="size-4 -rotate-90 transition-transform duration-200 ease-calm group-open:rotate-0" />
        {summary}
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

export function CoinGeckoCredit({ extra }: { extra?: ReactNode }) {
  return (
    <p className="m-0 text-[12.5px] leading-[1.5] text-muted">
      Pool, OHLCV, trades, liquidity events &amp; RWA data powered by{" "}
      <a className={buttonClass.link} href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">
        CoinGecko API
      </a>
      {extra}
    </p>
  );
}

/** Client fetch that surfaces the API's `{ error }` message instead of a status code. */
export async function fetchJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    ...init,
    headers: init?.body ? { "content-type": "application/json", ...init.headers } : init?.headers,
    cache: "no-store",
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : "The server didn’t answer as expected. Try again in a moment.";
    throw new FetchError(message, response.status);
  }
  return body as T;
}

export class FetchError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
