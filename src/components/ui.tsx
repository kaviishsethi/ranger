// Small shared primitives: pills, tags, buttons, the mark and the CoinGecko credit.
import clsx from "clsx";
import type { ReactNode } from "react";

const base =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full whitespace-nowrap text-[15px] font-[420] leading-none " +
  "transition-[color,background-color,box-shadow] duration-300 ease-calm select-none disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer";

export const buttonClass = {
  primary: clsx(base, // White on the blue clears 4.5:1 (#ededf3 lands at 4.0), as the canvas's own primary does.
    "h-11 px-5 sm:h-10 bg-accent text-white hover:bg-accent-hover active:bg-accent-press"),
  glass: clsx(
    base,
    "h-11 px-5 sm:h-10 bg-glass text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] hover:bg-glass-hover active:bg-glass-press",
  ),
  icon: clsx(
    base,
    "size-11 sm:size-10 bg-glass text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] hover:bg-glass-hover active:bg-glass-press",
  ),
  /** Glass at the 8px field radius, for actions that sit beside a text field. */
  field: clsx(
    base.replace("rounded-full", "rounded-[8px]"),
    "h-11 px-4 sm:h-10 bg-glass text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] hover:bg-glass-hover active:bg-glass-press",
  ),
  link: "cursor-pointer rounded-[2px] text-link underline decoration-1 underline-offset-4 transition-colors duration-300 ease-calm hover:text-lilac",
};

/** Segmented filter pill. Active is a fill step, never the accent blue. */
export function chipClass(active: boolean) {
  return clsx(
    "inline-flex h-11 sm:h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full px-4 text-[14px] font-[420] whitespace-nowrap",
    "transition-[color,background-color,box-shadow] duration-300 ease-calm",
    active
      ? "bg-ink/[0.92] text-ground"
      : "bg-transparent text-ink-soft shadow-[inset_0_0_0_1px_var(--color-line-strong)] hover:bg-glass hover:text-ink",
  );
}

export type Tone = "green" | "lilac" | "amber" | "coral" | "neutral" | "hollow";

const dot: Record<Tone, string> = {
  green: "bg-green",
  lilac: "bg-lilac",
  amber: "bg-amber",
  coral: "bg-coral",
  neutral: "bg-ink-soft",
  hollow: "bg-transparent shadow-[inset_0_0_0_1px_var(--color-ink-soft)]",
};

/** Status pill: a dot plus a label, the only place colour carries meaning. */
export function StatusPill({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={clsx(
        "inline-flex h-7 shrink-0 items-center gap-2 rounded-full bg-raised px-3 text-[13px] font-[420] whitespace-nowrap text-ink",
        "shadow-[inset_0_0_0_1px_var(--color-line)]",
        className,
      )}
    >
      <i aria-hidden className={clsx("size-[7px] rounded-full", dot[tone])} />
      {children}
    </span>
  );
}

/** Quiet status: a dot plus a crisp label, no capsule. Used inside rows where a pill would be noise. */
export function StatusDot({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={clsx("inline-flex shrink-0 items-center gap-2 text-[13.5px] font-[420] whitespace-nowrap text-ink", className)}>
      <i aria-hidden className={clsx("size-[7px] shrink-0 rounded-full", dot[tone])} />
      {children}
    </span>
  );
}

/** Hairline text field: 8px radius, lilac ring on focus, placeholder from the field-muted token. */
export const fieldClass =
  "h-11 min-w-0 rounded-[8px] bg-field px-3.5 text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] outline-none " +
  "transition-shadow duration-200 ease-calm placeholder:text-field-muted focus:shadow-[inset_0_0_0_2px_var(--color-lilac)] sm:h-10";

/** Native select styled as a glass control; the chevron is drawn by the caller. */
export const selectClass =
  "h-11 cursor-pointer appearance-none rounded-[8px] bg-glass pr-10 pl-3.5 text-[14px] font-[420] text-ink " +
  "shadow-[inset_0_0_0_1px_var(--color-line-strong)] transition-colors duration-300 ease-calm hover:bg-glass-hover sm:h-10";

export function Tag({ children, tone = "plain", title }: { children: ReactNode; tone?: "plain" | "lilac" | "amber"; title?: string }) {
  return (
    <span
      title={title}
      className={clsx(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-[4px] px-2 text-[12.5px] leading-none tracking-[0.01em] whitespace-nowrap",
        tone === "plain" && "bg-raised text-ink-soft",
        tone === "lilac" && "bg-link/20 text-lilac",
        tone === "amber" && "bg-amber/15 text-amber",
      )}
    >
      {children}
    </span>
  );
}

/** The Stillwatch mark, inlined: ink brackets and the amber stepped watch line from public/logo.svg. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={className}>
      <path fill="#ededf3" d="M12 8h32v4h-28v12h-4zM48 40h4v16h-32v-4h28z" />
      <path fill="#F0A830" d="M4 36h4v8h-4zM12 36h16v-16h24v8h-16v16h-24zM56 20h4v8h-4z" />
    </svg>
  );
}

export function Panel({ children, className, as: As = "section", ...rest }: {
  children: ReactNode;
  className?: string;
  as?: "section" | "div";
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <As className={clsx("rounded-[12px] bg-panel shadow-[inset_0_0_0_1px_var(--color-line)]", className)} {...rest}>
      {children}
    </As>
  );
}

/** Label for a figure (never above a heading). */
export function FigureLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("text-[12px] leading-[1.4] tracking-[0.02em] text-muted", className)}>{children}</div>;
}

export function CoinGeckoCredit({ extra }: { extra?: ReactNode }) {
  return (
    <p className="text-[12px] leading-[1.5] tracking-[0.02em] text-muted">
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
      ? body.error : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body as T;
}
