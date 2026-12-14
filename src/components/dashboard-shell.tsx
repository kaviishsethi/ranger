"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import clsx from "clsx";
import { RotateCw, SlidersHorizontal, X } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast, Toaster } from "sonner";
import { PolicyDrawer } from "./policy-drawer";
import type { StockHistory } from "@/server/stock-history";
import { usePhantom, WalletButton } from "./wallet";
import { PortfolioView } from "./portfolio-view";
import { DepositProvider } from "./managed";
import { PositionsView } from "./positions-view";
import { ReceiptsView } from "./receipts-view";
import { ScorecardView } from "./scorecard-view";
import { focusable, markOpener, returnFocus } from "./slide-over";
import type { AuditEntry, Overview, Policy, PositionsPayload, Receipt, ReceiptsPayload, RunResult, Scorecard, StrategistPayload } from "./types";
import { buttonClass, CoinGeckoCredit, fetchJson, SwitchControl } from "./ui";
import { parseView, tabNames, VIEWS, type View } from "./view";

/** What a dashboard refresh follows, so a failure names the operation that did succeed. */
type RefreshCause = "check" | "policy";

interface Location { view: View; pool: string | null; receipt: string | null; receiptSource?: Receipt["source"] }
/**
 * History entries opened from a Receipts row carry `evidence`, so closing the drawer can step back through them. A
 * Scorecard entry that opened a receipt from its audit lists carries `auditReceipt`, so Back lands on that button.
 */
type HistoryState = Location & { evidence?: boolean; auditReceipt?: string };

const tabs: { value: View; label: string }[] = [
  { value: "positions", label: "Pools" },
  { value: "portfolio", label: "Explore" },
  { value: "receipts", label: "Activity" },
  { value: "scorecard", label: "Backtests" },
];

/** Single-key shortcuts: all of them, `?` included, switch off together (WCAG 2.1.4). */
const shortcuts: { keys: string[]; action: string }[] = [
  { keys: ["1", "2", "3", "4"], action: "Pools, Explore, Activity, Backtests" },
  { keys: ["/"], action: "Focus the view’s filter" },
  { keys: ["P"], action: "Open pool settings" },
  { keys: ["R"], action: "Focus the pool check button" },
  { keys: ["?"], action: "Show these shortcuts" },
];

/** Keys that work whatever the switch says. */
const alwaysKeys: { keys: string[]; action: string }[] = [
  { keys: ["Esc"], action: "Close the open panel" },
];

const chartKeys: { keys: string[]; action: string }[] = [
  { keys: ["←", "→"], action: "Step along the curve" },
  { keys: ["Shift", "←", "→"], action: "Step ten times further" },
  { keys: ["Home", "End"], action: "First or last hour" },
];

const SHORTCUTS_KEY = "ranger:single-key-shortcuts";

/** The URL for a location, so reload, back and forward, and bookmarks land on the same screen. */
function urlFor({ view, pool, receipt, receiptSource }: Location) {
  const query = new URLSearchParams();
  if (view !== "positions") query.set("tab", tabNames[view]);
  if (pool) query.set("pool", pool);
  if (view === "receipts" && receipt) {
    query.set("decision", receipt);
    if (receiptSource) query.set("source", receiptSource);
  }
  const search = query.toString();
  return `${window.location.pathname}${search ? `?${search}` : ""}`;
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export function DashboardShell(props: {
  stocks: StockHistory[];
  overview: Overview;
  positions: PositionsPayload;
  receipts: ReceiptsPayload;
  scorecard: Scorecard;
  strategist: StrategistPayload;
  policy: Policy;
  initialView: View;
  initialPool: string | null;
  initialReceipt: string | null;
  initialReceiptSource?: Receipt["source"];
}) {
  const wallet = usePhantom();
  const [overview, setOverview] = useState(props.overview);
  const [positions, setPositions] = useState(props.positions);
  const [strategist, setStrategist] = useState(props.strategist);
  const [view, setView] = useState<View>(props.initialView);
  // Each view remembers its own pool: Receipts filters by it, Scorecard charts it.
  const [receiptsPool, setReceiptsPool] = useState(props.initialView === "receipts" ? props.initialPool : null);
  const [scorecardPool, setScorecardPool] = useState(props.initialView === "scorecard" ? props.initialPool : null);
  const [receiptId, setReceiptId] = useState(props.initialView === "receipts" ? props.initialReceipt : null);
  const [receiptSource, setReceiptSource] = useState(props.initialReceiptSource);
  const [receiptsGen, setReceiptsGen] = useState(0);
  // The audit receipt whose "Inspect receipt" button should take focus once Scorecard is showing again.
  const [auditFocus, setAuditFocus] = useState<{ id: string; at: number } | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);
  // Bumped on every "go and focus", so a shortcut to the view already showing still moves focus to its heading.
  const [focusTick, setFocusTick] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [singleKeys, setSingleKeys] = useState(true);
  const [running, setRunning] = useState(false);
  // `part: "receipts"` marks a refresh whose overview and positions landed but whose Receipts reload failed.
  const [refresh, setRefresh] = useState<{ status: "idle" | "refreshing" | "failed"; cause: RefreshCause; part?: "receipts" }>(
    { status: "idle", cause: "check" },
  );
  const runButton = useRef<HTMLButtonElement>(null);
  const policyButton = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const focusHeading = useRef<View | null>(null);
  // One generation per dashboard refresh. Only the newest may apply data, bump Receipts, or clear the busy state.
  const refreshGen = useRef(0);
  const receiptsSettled = useRef<{ gen: number; resolve: (error: string | null) => void } | null>(null);

  // WCAG 2.1.4: single-key shortcuts can be switched off, and the choice is remembered on this device.
  useEffect(() => {
    try {
      // Reads the saved preference once after hydration; the server render cannot know it.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (window.localStorage.getItem(SHORTCUTS_KEY) === "off") setSingleKeys(false);
    } catch {
      // Storage blocked: shortcuts stay on for this visit.
    }
  }, []);

  function toggleSingleKeys(on: boolean) {
    setSingleKeys(on);
    try {
      window.localStorage.setItem(SHORTCUTS_KEY, on ? "on" : "off");
    } catch {
      // The choice still holds for this visit.
    }
  }

  const go = useCallback((next: Location, mode: "push" | "replace" = "push", evidence = false) => {
    setView(next.view);
    if (next.view === "receipts") {
      setReceiptsPool(next.pool);
      setReceiptId(next.receipt);
      setReceiptSource(next.receiptSource);
    }
    if (next.view === "scorecard") setScorecardPool(next.pool);
    const url = urlFor(next);
    if (url !== `${window.location.pathname}${window.location.search}`) {
      const state: HistoryState = { ...next, evidence };
      window.history[mode === "push" ? "pushState" : "replaceState"](state, "", url);
    }
  }, []);

  /** Switch views and move focus to the new view's heading, so screen readers announce where they landed. */
  const goAndFocus = useCallback((next: Location, evidence = false) => {
    focusHeading.current = next.view;
    setFocusTick((n) => n + 1);
    go(next, "push", evidence);
  }, [go]);

  // Runs after the target view has committed, including a jump to the view already showing.
  useEffect(() => {
    if (focusHeading.current !== view) return;
    focusHeading.current = null;
    document.getElementById(`heading-${view}`)?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [view, focusTick]);

  // Back and forward restore the view and its pool from the URL.
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const query = new URLSearchParams(window.location.search);
      const next = parseView(query.get("tab"));
      setView(next);
      const auditReceipt = (event.state as HistoryState | null)?.auditReceipt;
      setAuditFocus(next === "scorecard" && auditReceipt ? { id: auditReceipt, at: event.timeStamp } : null);
      if (next === "receipts") {
        setReceiptsPool(query.get("pool"));
        setReceiptId(query.get("decision") ?? query.get("receipt"));
        const source = query.get("source");
        setReceiptSource(source === "runtime" || source === "replay" ? source : undefined);
      }
      if (next === "scorecard") setScorecardPool(query.get("pool"));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Back to Scorecard after inspecting an audit receipt: once the Scorecard panel is mounted and showing, and any
  // closing drawer has gone, focus returns to the same "Inspect receipt" button, or the visible heading if that
  // entry is gone. Never to an element in a hidden panel. Marking it as the opener makes a closing drawer agree.
  useEffect(() => {
    if (!auditFocus || view !== "scorecard") return;
    const until = performance.now() + 1500;
    let frame = 0;
    const attempt = () => {
      const panel = document.querySelector<HTMLElement>('[data-view="scorecard"]');
      const settled = focusable(panel) && !document.querySelector('[role="dialog"]');
      const button = [...document.querySelectorAll<HTMLElement>(`[data-audit-receipt="${CSS.escape(auditFocus.id)}"]`)].find(focusable);
      const heading = document.getElementById("heading-scorecard");
      const target = button ?? (focusable(heading) ? heading : null);
      if (settled && target) {
        markOpener(target);
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "center", behavior: "auto" });
        setAuditFocus(null);
      } else if (performance.now() < until) {
        frame = requestAnimationFrame(attempt);
      }
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [auditFocus, view]);

  /** Opens Policy; `opener` is the clicked button, or the focused element for the P shortcut. */
  const openPolicy = useCallback((opener: Element | null) => {
    markOpener(opener);
    setPolicyOpen(true);
  }, []);

  const openShortcuts = useCallback((opener: Element | null) => {
    markOpener(opener);
    setShortcutsOpen(true);
  }, []);

  // Keyboard: 1/2/3/4 views, / filter, p policy, r run check (focus only, never a run), ? shortcuts. All single keys,
  // `?` included, obey the switch; the footer's Shortcuts button is always the way back to it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!singleKeys) return;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (document.querySelector("[role=dialog], [role=menu], [role=alertdialog]")) return;
      if (event.key === "?") {
        event.preventDefault();
        openShortcuts(document.activeElement);
        return;
      }
      const next = VIEWS[Number(event.key) - 1];
      if (next) {
        event.preventDefault();
        goAndFocus({ view: next, pool: next === "receipts" ? receiptsPool : next === "scorecard" ? scorecardPool : null, receipt: null });
      } else if (event.key === "/") {
        const target = mainRef.current?.querySelector<HTMLElement>(`[data-view="${view}"] [data-primary-filter]`);
        if (target) {
          event.preventDefault();
          target.focus();
        }
      } else if (event.key === "p" || event.key === "P") {
        event.preventDefault();
        openPolicy(document.activeElement);
      } else if (event.key === "r" || event.key === "R") {
        event.preventDefault();
        if (view !== "positions") go({ view: "positions", pool: null, receipt: null });
        requestAnimationFrame(() => runButton.current?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, goAndFocus, openPolicy, openShortcuts, receiptsPool, scorecardPool, singleKeys, view]);

  /**
   * Receipts reports here when the rows for a refresh generation have loaded (error null) or failed. A later success
   * for the newest generation (Receipts' own Retry) clears a Receipts-only failure banner.
   */
  const onReceiptsSettled = useCallback((gen: number, error: string | null) => {
    const waiting = receiptsSettled.current;
    if (waiting?.gen === gen) {
      receiptsSettled.current = null;
      waiting.resolve(error);
    } else if (error === null && gen === refreshGen.current) {
      setRefresh((r) => (r.status === "failed" && r.part === "receipts" ? { status: "idle", cause: r.cause } : r));
    }
  }, []);

  /**
   * Re-reads overview, positions and receipts after a check or a policy save, without running the agent again. A new
   * generation invalidates every older read at once, Receipts included; only the newest generation applies anything,
   * and the dashboard reads as idle only once its Receipts reload settles. A Receipts-only failure is reported here.
   */
  async function refreshView(cause: RefreshCause) {
    const gen = ++refreshGen.current;
    setRefresh({ status: "refreshing", cause });
    // A superseded wait is released so it can return; its generation is no longer newest, so it changes nothing.
    receiptsSettled.current?.resolve(null);
    const receiptsDone = new Promise<string | null>((resolve) => {
      receiptsSettled.current = { gen, resolve };
    });
    setReceiptsGen(gen);
    try {
      const [nextOverview, nextPositions, nextStrategist] = await Promise.all([
        fetchJson<Overview>("/api/overview"),
        fetchJson<PositionsPayload>("/api/positions"),
        fetchJson<StrategistPayload>("/api/strategist"),
      ]);
      if (gen !== refreshGen.current) return;
      setOverview(nextOverview);
      setPositions(nextPositions);
      setStrategist(nextStrategist);
    } catch {
      // Only the newest refresh may report; an older failure is superseded by whatever followed it.
      if (gen === refreshGen.current) setRefresh({ status: "failed", cause });
      return;
    }
    const receiptsError = await receiptsDone;
    if (gen !== refreshGen.current) return;
    setRefresh(receiptsError === null ? { status: "idle", cause } : { status: "failed", cause, part: "receipts" });
  }

  async function runCheck() {
    if (running) return;
    setRunning(true);
    try {
      const result = await fetchJson<RunResult>("/api/agent/run", {
        method: "POST", body: JSON.stringify({ mode: "propose" }),
      });
      await refreshView("check");
      const summary = `Checked ${result.evaluated} of ${result.poolCount} pools`;
      if (result.errors.length) {
        toast.warning(summary, { description: result.errors[0].message });
      } else {
        toast.success(summary);
      }
    } catch (error) {
      toast.error("Pool check failed", { description: error instanceof Error ? error.message : "Try again." });
    } finally {
      setRunning(false);
    }
  }

  /**
   * Opens an audited backtest receipt in Evidence. The Scorecard entry remembers which button did it, and the new
   * entry is marked as Evidence's, so closing the drawer steps back to Scorecard and lands on that button.
   */
  function inspectAudit(entry: AuditEntry) {
    const here: HistoryState = { view: "scorecard", pool: scorecardPool, receipt: null, auditReceipt: entry.receiptId };
    window.history.replaceState({ ...(window.history.state as HistoryState | null), ...here }, "", window.location.href);
    goAndFocus({ view: "receipts", pool: receiptsPool, receipt: entry.receiptId, receiptSource: "replay" }, true);
  }

  /**
   * Closing Evidence steps back through the history entry that opened it. A deep link is replaced instead: a backtest
   * receipt is not in the live ledger, so it returns to Scorecard, and a live one to the Receipts list.
   */
  function closeReceipt(source = receiptSource) {
    if ((window.history.state as HistoryState | null)?.evidence) window.history.back();
    else if (source === "replay") {
      if (receiptId) setAuditFocus({ id: receiptId, at: performance.now() });
      go({ view: "scorecard", pool: scorecardPool, receipt: null }, "replace");
    } else go({ view: "receipts", pool: receiptsPool, receipt: null }, "replace");
  }

  const done = refresh.cause === "policy" ? "Settings saved" : "Check completed";
  const after = refresh.cause === "policy" ? "the settings change" : "the check";
  const refreshCopy = refresh.part === "receipts"
    ? { failed: `${done} · activity didn’t refresh`, stale: `Pool data is current. Activity predates ${after}.` }
    : { failed: `${done} · dashboard refresh failed`, stale: `Figures below predate ${after}.` };

  return (
    <DepositProvider wallet={wallet}>
    <Tabs.Root
      value={view}
      onValueChange={(value) => {
        window.scrollTo({ top: 0 });
        const next = value as View;
        go({ view: next, pool: next === "receipts" ? receiptsPool : next === "scorecard" ? scorecardPool : null, receipt: null });
      }}
      className="flex min-h-dvh flex-col"
    >
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <header className="sticky top-0 z-30 border-b border-line bg-raised">
        <div className="page-width masthead">
          <div className="flex items-center gap-2 text-[24px] leading-none font-bold tracking-[-0.05em] text-ink">
            <Image src="/logo.svg" alt="" unoptimized width={36} height={36} className="max-sm:w-8" />
            Ranger
          </div>
          <Tabs.List aria-label="Dashboard views" className="view-tabs">
            {tabs.map((tab, index) => (
              <Tabs.Tab key={tab.value} value={tab.value} aria-keyshortcuts={singleKeys ? String(index + 1) : undefined}>
                {tab.label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <div className="flex items-center gap-2">
            <button
              title="Pool settings"
              ref={policyButton}
              type="button"
              className="flex size-10 cursor-pointer items-center justify-center text-sm font-medium text-ink-soft hover:text-ink"
              onClick={(event) => openPolicy(event.currentTarget)}
              aria-label="Pool settings"
              aria-keyshortcuts={singleKeys ? "P" : undefined}
            >
              <SlidersHorizontal aria-hidden size={17} />
            </button>
            <WalletButton wallet={wallet} />
          </div>
        </div>
      </header>

      <main ref={mainRef} id="main-content" tabIndex={-1} className="page-width flex-1 pt-6 pb-14 outline-none sm:pt-8">
        {refresh.status !== "idle" && !running && (
          <div
            role={refresh.status === "failed" ? "alert" : "status"}
            className={clsx(
              "mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3",
              refresh.status === "failed" ? "border-coral/25 bg-rose-wash" : "border-line bg-raised",
            )}
          >
            <p className="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[14px] text-ink">
              <i aria-hidden className={clsx("size-[7px] rounded-full", refresh.status === "failed" ? "bg-coral" : "bg-accent")} />
              <span className="font-semibold">{refresh.status === "failed" ? refreshCopy.failed : "Refreshing the view…"}</span>
              {refresh.status === "failed" && <span className="text-ink-soft">{refreshCopy.stale}</span>}
            </p>
            {refresh.status === "failed" && (
              <button type="button" className={clsx(buttonClass.secondary, "gap-1.5")} onClick={() => void refreshView(refresh.cause)}>
                <RotateCw aria-hidden className="size-3.5" />
                Refresh view
              </button>
            )}
          </div>
        )}
        <Tabs.Panel value="portfolio" keepMounted data-view="portfolio" className="outline-none data-hidden:hidden">
          <PortfolioView wallet={wallet} stocks={props.stocks} />
        </Tabs.Panel>
        <Tabs.Panel value="positions" keepMounted data-view="positions" className="outline-none data-hidden:hidden">
          <PositionsView
            positions={positions.positions}
            updatedAt={positions.updatedAt}
            runButton={runButton}
            singleKeys={singleKeys}
            running={running}
            onRunCheck={() => void runCheck()}
            onOpenReceipts={(pool) => goAndFocus({ view: "receipts", pool, receipt: null })}
            onOpenScorecard={(pool) => goAndFocus({ view: "scorecard", pool, receipt: null })}
          />
        </Tabs.Panel>
        <Tabs.Panel value="receipts" keepMounted data-view="receipts" className="outline-none data-hidden:hidden">
          <ReceiptsView
            initial={props.receipts}
            pools={positions.positions}
            pool={receiptsPool}
            receiptId={receiptId}
            receiptSource={receiptSource}
            active={view === "receipts"}
            onPoolChange={(pool) => go({ view: "receipts", pool, receipt: null }, "replace")}
            onOpenReceipt={(receipt, receiptSource) => go({ view: "receipts", pool: receiptsPool, receipt, receiptSource }, "push", true)}
            onCloseReceipt={closeReceipt}
            refreshGen={receiptsGen}
            onRefreshSettled={onReceiptsSettled}
            refreshFailedAbove={refresh.status === "failed" && refresh.part === "receipts"}
            running={running}
            onRunCheck={() => void runCheck()}
          />
        </Tabs.Panel>
        <Tabs.Panel value="scorecard" data-view="scorecard" className="outline-none">
          <ScorecardView
            scorecard={props.scorecard}
            strategist={strategist}
            pool={scorecardPool}
            onPoolChange={(pool) => go({ view: "scorecard", pool, receipt: null }, "replace")}
            onInspect={inspectAudit}
            onStrategistUpdated={() => refreshView("policy")}
          />
        </Tabs.Panel>
      </main>

      <footer className="border-t border-line">
        <div className="page-width flex flex-wrap items-center justify-between gap-x-4 py-4">
          <CoinGeckoCredit />
          <button
            type="button"
            onClick={(event) => openShortcuts(event.currentTarget)}
            aria-keyshortcuts={singleKeys ? "Shift+/" : undefined}
            className="-ml-2 inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-[4px] px-2 text-[13px] text-ink-soft transition-colors duration-200 ease-calm hover:bg-wash hover:text-ink"
          >
            Keyboard shortcuts {singleKeys ? <Kbd>?</Kbd> : <span className="text-muted">· single keys off</span>}
          </button>
        </div>
      </footer>

      <PolicyDrawer
        open={policyOpen}
        onOpenChange={setPolicyOpen}
        onSaved={() => void refreshView("policy")}
        initialPolicy={props.policy}
        pools={positions.positions}
        execution={overview.execution}
        fallbackFocus={policyButton}
      />
      <Dialog.Root open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgba(8,32,25,0.32)] transition-opacity duration-200 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
          <Dialog.Viewport className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center">
            <Dialog.Popup finalFocus={() => returnFocus()} className="surface scroll-quiet max-h-[calc(100dvh-24px)] w-full max-w-[420px] overflow-y-auto p-6 outline-none transition-[opacity,translate] duration-200 ease-calm data-ending-style:translate-y-[4px] data-ending-style:opacity-0 data-starting-style:translate-y-[4px] data-starting-style:opacity-0">
              <div className="mb-3 flex items-center justify-between gap-4">
                <Dialog.Title className="m-0 text-[26px] leading-[1.1] font-semibold text-ink">Keyboard shortcuts</Dialog.Title>
                <Dialog.Close aria-label="Close" className={buttonClass.icon}>
                  <X aria-hidden className="size-4" />
                </Dialog.Close>
              </div>
              <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 border-t border-line-strong py-2.5">
                <span className="flex flex-col gap-0.5">
                  <span className="text-[15px] font-semibold text-ink">Single-key shortcuts</span>
                  <span className="text-[13px] leading-[1.4] text-muted">Off frees 1, 2, 3, 4, /, P, R and ? for screen readers and voice control. Reopen this from the footer.</span>
                </span>
                <SwitchControl checked={singleKeys} onCheckedChange={toggleSingleKeys} />
              </label>
              <KeyList rows={shortcuts} off={!singleKeys} />
              <KeyList rows={alwaysKeys} />
              <h3 className="mt-5 mb-1 text-[19px] font-semibold text-ink">Equity chart, once focused</h3>
              <KeyList rows={chartKeys} />
              <p className="m-0 mt-3 text-[13px] leading-[1.45] text-muted">Shortcuts pause while you type in a field or a panel is open.</p>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
      {/* Bottom-left, under every drawer and dialog (z-30 < z-40 backdrop < z-50 panel): a toast never covers Save. */}
      <Toaster
        theme="light"
        position="bottom-left"
        offset={16}
        mobileOffset={16}
        style={{ zIndex: 30 }}
        toastOptions={{
          style: {
            background: "var(--color-raised)",
            color: "var(--color-ink)",
            border: "1px solid var(--color-line)",
            borderRadius: "12px",
            fontFamily: "var(--font-sans)",
          },
        }}
      />
    </Tabs.Root>
    </DepositProvider>
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="num inline-flex h-6 min-w-6 items-center justify-center rounded-[4px] border border-line-strong bg-ground px-1.5 font-sans text-[12px] font-semibold text-ink">
      {children}
    </kbd>
  );
}

/** Shortcut rows; while single keys are off their keycaps give way to a plain "Off". */
function KeyList({ rows, off }: { rows: { keys: string[]; action: string }[]; off?: boolean }) {
  return (
    <dl className="m-0 flex flex-col">
      {rows.map((row) => (
        <div key={row.action} className="flex items-center justify-between gap-4 border-t border-line py-2.5 text-[14px]">
          <dt className={off ? "text-muted" : "text-ink-soft"}>{row.action}</dt>
          <dd className="m-0 flex gap-1">
            {off ? <span className="text-[13px] font-semibold text-muted">Off</span> : row.keys.map((key) => <Kbd key={key}>{key}</Kbd>)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
