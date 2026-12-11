"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import clsx from "clsx";
import { Play, RotateCw, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast, Toaster } from "sonner";
import { RosetteMedallion } from "./ornament";
import { PolicyDrawer } from "./policy-drawer";
import { PositionsView, sessionMeta } from "./positions-view";
import { ReceiptsView } from "./receipts-view";
import { ScorecardView } from "./scorecard-view";
import { focusable, markOpener, returnFocus } from "./slide-over";
import type { AuditEntry, Overview, Policy, PositionsPayload, Receipt, ReceiptsPayload, RunResult, Scorecard, StrategistPayload } from "./types";
import { buttonClass, CoinGeckoCredit, fetchJson, SwitchControl, toneDot } from "./ui";
import { parseView, type View } from "./view";

/** What a dashboard refresh follows, so a failure names the operation that did succeed. */
type RefreshCause = "check" | "policy";

interface Location { view: View; pool: string | null; receipt: string | null; receiptSource?: Receipt["source"] }
/**
 * History entries opened from a Receipts row carry `evidence`, so closing the drawer can step back through them. A
 * Scorecard entry that opened a receipt from its audit lists carries `auditReceipt`, so Back lands on that button.
 */
type HistoryState = Location & { evidence?: boolean; auditReceipt?: string };

const tabs: { value: View; label: string }[] = [
  { value: "positions", label: "Positions" },
  { value: "receipts", label: "Receipts" },
  { value: "scorecard", label: "Scorecard" },
];

/** Single-key shortcuts: all of them, `?` included, switch off together (WCAG 2.1.4). */
const shortcuts: { keys: string[]; action: string }[] = [
  { keys: ["1", "2", "3"], action: "Positions, Receipts, Scorecard" },
  { keys: ["/"], action: "Focus the view’s filter" },
  { keys: ["P"], action: "Open Policy" },
  { keys: ["R"], action: "Focus Run check" },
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
  if (view !== "positions") query.set("tab", view);
  if (view !== "positions" && pool) query.set("pool", pool);
  if (view === "receipts" && receipt) {
    query.set("receipt", receipt);
    if (receiptSource) query.set("source", receiptSource);
  }
  const search = query.toString();
  return `${window.location.pathname}${search ? `?${search}` : ""}`;
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export function DashboardShell(props: {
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
  // Monotonic request guard: every read takes a ticket, and a response lands only if no newer one has.
  const ticket = useRef(0);
  const applied = useRef({ overview: 0 });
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
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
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
        setReceiptId(query.get("receipt"));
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

  // Keyboard: 1/2/3 views, / filter, p policy, r run check (focus only, never a run), ? shortcuts. All single keys,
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
      const views: Record<string, View> = { "1": "positions", "2": "receipts", "3": "scorecard" };
      const next = views[event.key];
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
        runButton.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goAndFocus, openPolicy, openShortcuts, receiptsPool, scorecardPool, singleKeys, view]);

  const readOverview = useCallback(async () => {
    const id = ++ticket.current;
    const next = await fetchJson<Overview>("/api/overview");
    if (id > applied.current.overview) {
      applied.current.overview = id;
      setOverview(next);
    }
  }, []);

  // The market-session indicator is a clock: refresh it once a minute.
  useEffect(() => {
    const timer = setInterval(() => void readOverview().catch(() => undefined), 60_000);
    return () => clearInterval(timer);
  }, [readOverview]);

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
    const id = ++ticket.current;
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
      if (id > applied.current.overview) {
        applied.current.overview = id;
        setOverview(nextOverview);
      }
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
    const work = fetchJson<RunResult>("/api/agent/run", { method: "POST", body: JSON.stringify({ mode: "propose" }) });
    toast.promise(work, {
      loading: "Checking mainnet pools…",
      success: (result) => {
        const failed = result.errors.length;
        return {
          message: `Checked ${result.evaluated} of ${result.poolCount} pools · ${result.receipts.length} ` +
              `${result.receipts.length === 1 ? "receipt" : "receipts"}`,
          description: failed ? `${failed} pool${failed === 1 ? "" : "s"} reported an error. ${result.errors[0].message}` : undefined,
        };
      },
      error: (error: Error) => ({ message: "Check failed", description: `${error.message} Nothing changed; run the check again.` }),
    });
    try {
      await work;
    } catch {
      // The toast already reports the failed check.
      setRunning(false);
      return;
    }
    // The check itself succeeded; a failed refresh must not read as a failed check, and must not re-run it.
    await refreshView("check");
    setRunning(false);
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

  const session = sessionMeta[overview.marketSession.session];
  const etTime = overview.marketSession.etLabel.replace(/^\w+,\s*/, "");
  const { execution } = overview;
  const live = execution.liveTradingEnabled && execution.privyConfigured;
  const executionLabel = live
    ? execution.allowTokenizedStocksLive ? "Live · Signing" : "Live · Crypto"
    : execution.ownerConfigured ? "Mainnet · Propose" : "Mainnet · Live";
  const executionTitle = live
    ? "Privy signs prepared agent transactions under the allowlist policy; signing only, never broadcasts automatically"
    : execution.ownerConfigured
      ? "Checks read Solana mainnet and build unsigned transactions for the owner wallet"
      : "Checks read Solana mainnet; set SOLANA_OWNER_PUBKEY to build unsigned transactions";
  const done = refresh.cause === "policy" ? "Policy saved" : "Check completed";
  const after = refresh.cause === "policy" ? "the policy change" : "the check";
  const refreshCopy = refresh.part === "receipts"
    ? { failed: `${done} · receipts didn’t refresh`, stale: `Positions are current; the Receipts ledger predates ${after}.` }
    : { failed: `${done} · dashboard refresh failed`, stale: `Figures below predate ${after}.` };

  return (
    <Tabs.Root
      value={view}
      onValueChange={(value) => {
        const next = value as View;
        go({ view: next, pool: next === "receipts" ? receiptsPool : next === "scorecard" ? scorecardPool : null, receipt: null });
      }}
      className="flex min-h-dvh flex-col"
    >
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <header className="sticky top-0 z-30 border-b border-line-strong bg-raised/95 backdrop-blur-[6px] after:pointer-events-none after:absolute after:inset-x-0 after:bottom-[3px] after:h-px after:bg-gilt/45 after:content-['']">
        {/* Below 360px (a 320px phone) the rosette, gaps and Run check tighten so mark, mode, Policy and Run check never overlap. */}
        <div className="mx-auto grid max-w-[1240px] grid-cols-[minmax(0,1fr)_auto] grid-rows-[51px_44px] items-center gap-x-3 px-4 max-[359px]:gap-x-2 sm:px-6 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:grid-rows-[64px] lg:gap-x-6">
          <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2.5 max-[359px]:gap-2">
            <RosetteMedallion size={36} className="max-sm:size-[34px]" />
            <span className="flex min-w-0 flex-col gap-[3px]">
              <span className="font-display text-[25px] leading-none font-semibold tracking-[-0.01em] text-ink">Ranger</span>
              {/* Below xl the mode seal sits under the wordmark, so the mode is plain before anyone presses Run check. */}
              <span className="inline-flex items-center gap-1.5 text-[12px] leading-[14px] font-semibold tracking-[0.06em] whitespace-nowrap text-muted uppercase xl:hidden">
                <i aria-hidden className={clsx("size-[6px] shrink-0 rounded-full", live ? "bg-green" : "ring-1 ring-inset ring-muted")} />
                {executionLabel}
              </span>
            </span>
            <span className="ml-2 hidden items-center gap-2 border-l border-line pl-3.5 text-[13.5px] whitespace-nowrap text-ink-soft xl:inline-flex">
              <i aria-hidden className={clsx("size-[7px] rounded-full", toneDot[session.tone])} />
              <span className="font-semibold text-ink">{session.short}</span>
              <span aria-hidden className="text-muted">·</span>
              <span className="num">{etTime}</span>
            </span>
          </div>

          <Tabs.List
            aria-label="Dashboard views"
            className="relative col-span-2 row-start-2 flex h-full self-stretch lg:col-span-1 lg:col-start-2 lg:row-start-1"
          >
            {tabs.map((tab) => (
              <Tabs.Tab
                key={tab.value}
                value={tab.value}
                aria-keyshortcuts={singleKeys ? String(tabs.indexOf(tab) + 1) : undefined}
                className={clsx(
                  "relative flex h-full flex-1 cursor-pointer items-center justify-center px-4 font-display text-[19px] font-semibold whitespace-nowrap text-ink-soft max-[359px]:px-2 max-[359px]:text-[18px] lg:flex-none lg:px-5 lg:text-[20px]",
                  "transition-colors duration-200 ease-calm hover:text-ink data-active:text-ink focus-visible:-outline-offset-4",
                )}
              >
                {tab.label}
              </Tabs.Tab>
            ))}
            <Tabs.Indicator className="absolute bottom-0 left-0 h-[2px] w-(--active-tab-width) translate-x-(--active-tab-left) bg-accent transition-[translate,width] duration-300 ease-calm" />
          </Tabs.List>

          <div className="col-start-2 row-start-1 flex items-center justify-end gap-2 max-[359px]:gap-1.5 lg:col-start-3">
            <span
              className="mr-1 hidden h-7 items-center gap-1.5 rounded-[4px] border border-line px-2.5 text-[12px] font-semibold tracking-[0.06em] whitespace-nowrap text-muted uppercase xl:inline-flex"
              title={executionTitle}
            >
              <i aria-hidden className={clsx("size-[6px] rounded-full", live ? "bg-green" : "ring-1 ring-inset ring-muted")} />
              {executionLabel}
            </span>
            <button
              ref={policyButton}
              type="button"
              className={clsx(buttonClass.secondary, "max-sm:w-11 max-sm:px-0")}
              onClick={(event) => openPolicy(event.currentTarget)}
              aria-label="Policy"
              aria-keyshortcuts={singleKeys ? "P" : undefined}
            >
              <SlidersHorizontal aria-hidden className="size-4 sm:hidden" />
              <span className="max-sm:sr-only">Policy</span>
            </button>
            <div className="flex items-center">
              <button
                ref={runButton}
                type="button"
                aria-keyshortcuts={singleKeys ? "R" : undefined}
                data-pending={running || undefined}
                aria-busy={running || undefined}
                className={clsx(buttonClass.primary, "max-sm:px-3.5 max-[359px]:w-11 max-[359px]:px-0")}
                onClick={() => void runCheck()}
                disabled={running}
              >
                <Play aria-hidden className="size-4 min-[360px]:hidden" />
                <span className="max-[359px]:sr-only">{running ? "Checking…" : "Run check"}</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      <main ref={mainRef} id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1240px] flex-1 px-4 pt-6 pb-16 outline-none sm:px-6 sm:pt-9">
        {refresh.status !== "idle" && !running && (
          <div
            role={refresh.status === "failed" ? "alert" : "status"}
            className={clsx(
              "mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[6px] border px-4 py-3",
              refresh.status === "failed" ? "border-[#e2bdb3] bg-rose-wash" : "border-line bg-raised",
            )}
          >
            <p className="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[14.5px] text-ink">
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
        <Tabs.Panel value="positions" keepMounted data-view="positions" className="outline-none data-hidden:hidden">
          <PositionsView
            positions={positions.positions}
            updatedAt={positions.updatedAt}
            session={overview.marketSession.session}
            etTime={etTime}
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

      <footer className="border-t border-line-strong bg-raised/60">
        <div className="mx-auto flex max-w-[1240px] flex-col gap-1.5 px-4 py-6 sm:px-6">
          <CoinGeckoCredit
            extra={<> · Pool state from Meteora DLMM and DLMM Pro · Accounts and transactions via Solana RPC · NYSE reference closes from Yahoo Finance</>}
          />
          <button
            type="button"
            onClick={(event) => openShortcuts(event.currentTarget)}
            aria-keyshortcuts={singleKeys ? "Shift+/" : undefined}
            className="-ml-2 inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-[4px] px-2 text-[13.5px] text-ink-soft transition-colors duration-200 ease-calm hover:bg-wash hover:text-ink"
          >
            Keyboard shortcuts {singleKeys ? <Kbd>?</Kbd> : <span className="text-muted">· single keys off</span>}
          </button>
          <p className="m-0 text-[12.5px] leading-[1.5] text-muted">
            Positions and Receipts are read live from Solana mainnet on each check. The Scorecard is a historical backtest
            on snapshot {overview.snapshot.version} · sha256{" "}
            <span className="font-mono">{overview.snapshot.manifestSha256.slice(0, 12)}</span> · generated{" "}
            <span className="num">{overview.snapshot.generatedAt.slice(0, 10)}</span>
            {overview.snapshot.validationPassed ? " · validated" : " · validation failed"}.
          </p>
        </div>
      </footer>

      <PolicyDrawer
        open={policyOpen}
        onOpenChange={setPolicyOpen}
        onSaved={() => void refreshView("policy")}
        initialPolicy={props.policy}
        pools={positions.positions}
        execution={overview.execution}
        executionLabel={executionLabel}
        fallbackFocus={policyButton}
      />
      <Dialog.Root open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgba(38,27,18,0.28)] transition-opacity duration-200 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
          <Dialog.Viewport className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center">
            <Dialog.Popup finalFocus={() => returnFocus()} className="plate-framed scroll-quiet max-h-[calc(100dvh-24px)] w-full max-w-[420px] overflow-y-auto p-6 outline-none transition-[opacity,translate] duration-200 ease-calm data-ending-style:translate-y-[4px] data-ending-style:opacity-0 data-starting-style:translate-y-[4px] data-starting-style:opacity-0">
              <div className="mb-3 flex items-center justify-between gap-4">
                <Dialog.Title className="m-0 font-display text-[26px] leading-[1.1] font-semibold text-ink">Keyboard shortcuts</Dialog.Title>
                <Dialog.Close aria-label="Close" className={buttonClass.icon}>
                  <X aria-hidden className="size-4" />
                </Dialog.Close>
              </div>
              <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 border-t border-line-strong py-2.5">
                <span className="flex flex-col gap-0.5">
                  <span className="text-[15px] font-semibold text-ink">Single-key shortcuts</span>
                  <span className="text-[13px] leading-[1.4] text-muted">Off frees 1, 2, 3, /, P, R and ? for screen readers and voice control. Reopen this from the footer.</span>
                </span>
                <SwitchControl checked={singleKeys} onCheckedChange={toggleSingleKeys} />
              </label>
              <KeyList rows={shortcuts} off={!singleKeys} />
              <KeyList rows={alwaysKeys} />
              <h3 className="mt-5 mb-1 font-display text-[19px] font-semibold text-ink">Equity chart, once focused</h3>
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
            background: "#faf4e6",
            color: "#261b12",
            border: "1px solid #7d643c",
            borderRadius: "6px",
            fontFamily: "var(--font-sans)",
          },
        }}
      />
    </Tabs.Root>
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="num inline-flex h-6 min-w-6 items-center justify-center rounded-[4px] border border-line-strong bg-ground px-1.5 font-sans text-[12.5px] font-semibold text-ink">
      {children}
    </kbd>
  );
}

/** Shortcut rows; while single keys are off their keycaps give way to a plain "Off". */
function KeyList({ rows, off }: { rows: { keys: string[]; action: string }[]; off?: boolean }) {
  return (
    <dl className="m-0 flex flex-col">
      {rows.map((row) => (
        <div key={row.action} className="flex items-center justify-between gap-4 border-t border-line py-2.5 text-[14.5px]">
          <dt className={off ? "text-muted" : "text-ink-soft"}>{row.action}</dt>
          <dd className="m-0 flex gap-1">
            {off ? <span className="text-[13.5px] font-semibold text-muted">Off</span> : row.keys.map((key) => <Kbd key={key}>{key}</Kbd>)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
