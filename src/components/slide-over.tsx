"use client";

import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { buttonClass } from "./ui";

/**
 * Ivory parchment sheet from the right, shared by Evidence and Policy. Title first, no eyebrow. On close, focus goes
 * back to the opener when it is still visible, otherwise to `fallbackFocus` or <main>, so it never drops to <body>.
 */
export function SlideOver({ open, onOpenChange, title, subtitle, children, footer, fallbackFocus }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  fallbackFocus?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgba(38,27,18,0.28)] transition-opacity duration-300 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex justify-end">
          <Dialog.Popup
            finalFocus={() => returnFocus(fallbackFocus)}
            className="flex h-full w-full flex-col overflow-hidden border-line-strong bg-raised outline-none transition-[translate] duration-[420ms] ease-sheet data-ending-style:translate-x-full data-starting-style:translate-x-full sm:max-w-[600px] sm:border-l"
          >
            <div className="flex items-start justify-between gap-4 border-b border-line-strong px-5 pt-5 pb-4 sm:px-7">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Dialog.Title className="m-0 font-display text-[30px] leading-[1.08] font-semibold tracking-[-0.01em] text-ink">{title}</Dialog.Title>
                {subtitle && (
                  <Dialog.Description render={<div />} className="m-0 text-[14px] leading-[1.45] text-ink-soft">{subtitle}</Dialog.Description>
                )}
              </div>
              <Dialog.Close aria-label="Close" className={buttonClass.icon}>
                <X aria-hidden className="size-4" />
              </Dialog.Close>
            </div>
            <div className="scroll-quiet flex-1 overflow-y-auto overscroll-contain px-5 py-6 sm:px-7">{children}</div>
            {footer && <div className="border-t border-line-strong bg-raised px-5 py-4 sm:px-7">{footer}</div>}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Somewhere focus can actually land and be seen: connected, laid out with a real box, and not inside a hidden view
 * or an `aria-hidden` subtree.
 */
export function focusable(el: Element | null | undefined): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected || el.offsetParent === null) return false;
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && !el.closest('[hidden], [aria-hidden="true"]');
}

/**
 * Where focus goes when a drawer or dialog closes: the element that opened it, if it is still visible; else the
 * stable fallback; else <main>. Never <body>.
 */
export function returnFocus(fallback?: RefObject<HTMLElement | null>): HTMLElement | true {
  const opener = document.querySelector<HTMLElement>("[data-drawer-opener='true']");
  document.querySelectorAll("[data-drawer-opener]").forEach((node) => node.removeAttribute("data-drawer-opener"));
  if (focusable(opener)) return opener;
  if (focusable(fallback?.current)) return fallback.current;
  return document.getElementById("main-content") ?? true;
}

/** Marks the element that opened a drawer or dialog, so focus can come back to it after it closes. */
export function markOpener(element: Element | null) {
  document.querySelectorAll("[data-drawer-opener]").forEach((node) => node.removeAttribute("data-drawer-opener"));
  if (element instanceof HTMLElement && element !== document.body) element.setAttribute("data-drawer-opener", "true");
}
