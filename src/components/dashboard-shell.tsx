"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import { Tabs } from "@base-ui/react/tabs";
import clsx from "clsx";
import { ChevronDown, RotateCw, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast, Toaster } from "sonner";
import { PolicyDrawer } from "./policy-drawer";
import { PositionsView, sessionMeta } from "./positions-view";
import { ReceiptsView } from "./receipts-view";
import { ScorecardView } from "./scorecard-view";
import type { Overview, Policy, PositionsPayload, ReceiptsPayload, RunResult, Scorecard } from "./types";
import { buttonClass, chipClass, CoinGeckoCredit, fetchJson, Mark, StatusPill } from "./ui";
import { parseView, type View } from "./view";

type RunMode = "simulate" | "propose";

const tabs: { value: View; label: string }[] = [
  { value: "positions", label: "Positions" },
  { value: "receipts", label: "Receipts" },
  { value: "scorecard", label: "Scorecard" },
];

const shortcuts: { keys: string; action: string }[] = [
  { keys: "1 · 2 · 3", action: "Positions, Receipts, Scorecard" },
  { keys: "/", action: "Focus the view’s filter" },
  { keys: "P", action: "Open Policy" },
  { keys: "R", action: "Focus Run check" },
  { keys: "?", action: "Show these shortcuts" },
  { keys: "Esc", action: "Close the open panel" },
];

/** The URL for a view, so reload, back and forward, and bookmarks land on the same screen. */
function urlFor(view: View, pool: string | null) {
  const query = new URLSearchParams();
  if (view !== "positions") query.set("tab", view);
  if (view === "receipts" && pool) query.set("pool", pool);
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
  policy: Policy;
  initialView: View;
  initialPool: string | null;
}) {
  const [overview, setOverview] = useState(props.overview);
  const [positions, setPositions] = useState(props.positions);
  const [view, setView] = useState<View>(props.initialView);
  const [receiptsPool, setReceiptsPool] = useState<string | null>(props.initialPool);
  const [receiptsRefresh, setReceiptsRefresh] = useState(0);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [running, setRunning] = useState<RunMode | null>(null);
  const [refreshState, setRefreshState] = useState<"idle" | "refreshing" | "failed">("idle");
  const runButton = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  const navigate = useCallback((next: View, pool: string | null, mode: "push" | "replace" = "push") => {
    setView(next);
    setReceiptsPool(pool);
    const url = urlFor(next, pool);
    if (url !== `${window.location.pathname}${window.location.search}`) {
      window.history[mode === "push" ? "pushState" : "replaceState"]({ view: next, pool }, "", url);
    }
  }, []);

  // Back and forward restore the view and the receipts pool from the URL.
  useEffect(() => {
    const onPop = () => {
      const query = new URLSearchParams(window.location.search);
      setView(parseView(query.get("tab")));
      setReceiptsPool(query.get("pool"));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Keyboard: 1/2/3 views, / filter, p policy, r run check (focus only, never a run), ? shortcuts.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (document.querySelector("[role=dialog], [role=menu], [role=alertdialog]")) return;
      const views: Record<string, View> = { "1": "positions", "2": "receipts", "3": "scorecard" };
      if (views[event.key]) {
        event.preventDefault();
        navigate(views[event.key], views[event.key] === "receipts" ? receiptsPool : null);
      } else if (event.key === "/") {
        const target = mainRef.current?.querySelector<HTMLElement>(`[data-view="${view}"] [data-primary-filter]`);
        if (target) {
          event.preventDefault();
          target.focus();
        }
      } else if (event.key === "p" || event.key === "P") {
        event.preventDefault();
        setPolicyOpen(true);
      } else if (event.key === "r" || event.key === "R") {
        event.preventDefault();
        runButton.current?.focus();
      } else if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, receiptsPool, view]);

  const refreshOverview = useCallback(async () => {
    setOverview(await fetchJson<Overview>("/api/overview"));
  }, []);

  // The market-session pill is a clock: refresh it once a minute.
  useEffect(() => {
    const timer = setInterval(() => void refreshOverview().catch(() => undefined), 60_000);
    return () => clearInterval(timer);
  }, [refreshOverview]);

  async function refreshDashboard() {
    const [nextOverview, nextPositions] = await Promise.all([
      fetchJson<Overview>("/api/overview"),
      fetchJson<PositionsPayload>("/api/positions"),
    ]);
    setOverview(nextOverview);
    setPositions(nextPositions);
  }

  /** Re-reads overview, positions and receipts without running the agent again. */
  async function refreshView() {
    setRefreshState("refreshing");
    try {
      await refreshDashboard();
      setReceiptsRefresh((n) => n + 1);
      setRefreshState("idle");
    } catch {
      setRefreshState("failed");
    }
  }

  async function runCheck(mode: RunMode) {
    if (running) return;
    setRunning(mode);
    const work = fetchJson<RunResult>("/api/agent/run", { method: "POST", body: JSON.stringify({ mode }) });
    toast.promise(work, {
      loading: mode === "simulate" ? "Checking 11 pools against live data…" : "Building unsigned transactions…",
      success: (result) => {
        // Simulate skips pools already evaluated on the current hourly bar; say so rather than "Checked 0 of 11".
        const sameBar = result.poolCount - result.evaluated - result.errors.length;
        const failed = result.errors.length;
        return {
          message: result.evaluated === 0 && sameBar > 0
            ? "No new hourly bar since the last check"
            : `Checked ${result.evaluated} of ${result.poolCount} pools · ${result.receipts.length} ` +
              `${result.receipts.length === 1 ? "receipt" : "receipts"}`,
          description: [
            sameBar > 0 ? `${sameBar} pool${sameBar === 1 ? " was" : "s were"} already evaluated on this bar; prices refreshed.` : "",
            mode === "propose" ? "Unsigned proposals attached to each receipt." : "Virtual positions only; nothing was signed.",
            failed ? `${failed} pool${failed === 1 ? "" : "s"} failed: ${result.errors[0].message}` : "",
          ].filter(Boolean).join(" "),
        };
      },
      error: (error: Error) => ({ message: "Check failed", description: error.message }),
    });
    try {
      await work;
    } catch {
      // The toast already reports the failed check.
      setRunning(null);
      return;
    }
    // The check itself succeeded; a failed refresh must not read as a failed check, and must not re-run it.
    await refreshView();
    setRunning(null);
  }

  function scrollTop() {
    // CSS scroll-behavior does not reach a scripted smooth scroll, so reduced motion is checked here.
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
  }

  function openReceiptsFor(poolAddress: string) {
    navigate("receipts", poolAddress);
    scrollTop();
  }

  const session = sessionMeta[overview.marketSession.session];
  const live = overview.execution.liveTradingEnabled && overview.execution.privyConfigured;
  const executionLabel = !live ? "Sim & Replay" : overview.execution.allowTokenizedStocksLive ? "Live enabled" : "Live · Crypto only";

  return (
    <Tabs.Root value={view} onValueChange={(value) => navigate(value as View, value === "receipts" ? receiptsPool : null)} className="flex min-h-dvh flex-col">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <header className="sticky top-0 z-30 border-b border-line bg-ground/88 backdrop-blur-[20px]">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center gap-x-3 gap-y-2 sm:gap-x-6 px-4 pt-3 sm:px-6 lg:flex-nowrap lg:py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Mark className="size-7 shrink-0" />
            <span className="text-[19px] font-[480] tracking-[0.015em] text-ink">Stillwatch</span>
            <span className="hidden sm:contents">
              <StatusPill tone={session.tone}>
                <span>{session.label}</span>
                <span className="num font-[400] text-muted">{overview.marketSession.etLabel}</span>
              </StatusPill>
            </span>
          </div>

          <Tabs.List
            aria-label="Dashboard views"
            className="relative order-last -mx-4 flex w-[calc(100%+2rem)] gap-1 overflow-x-auto px-4 sm:-mx-6 sm:w-[calc(100%+3rem)] sm:px-6 lg:order-none lg:mx-0 lg:w-auto lg:px-0"
          >
            {tabs.map((tab) => (
              <Tabs.Tab
                key={tab.value}
                value={tab.value}
                className={clsx(
                  "relative flex h-12 cursor-pointer items-center px-3 text-[16px] font-[420] whitespace-nowrap text-ink-soft",
                  "transition-colors duration-300 ease-calm hover:text-ink data-active:text-ink focus-visible:-outline-offset-4",
                )}
              >
                {tab.label}
              </Tabs.Tab>
            ))}
            <Tabs.Indicator className="absolute bottom-0 left-0 h-[2px] w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-ink transition-[translate,width] duration-300 ease-calm" />
          </Tabs.List>

          <div className="ml-auto flex items-center gap-2">
            <span className="hidden md:contents">
              <StatusPill tone={live ? "green" : "hollow"}>{executionLabel}</StatusPill>
            </span>
            <button type="button" className={clsx(buttonClass.glass, "max-sm:w-11 max-sm:px-0")} onClick={() => setPolicyOpen(true)} aria-label="Policy" aria-keyshortcuts="P">
              <SlidersHorizontal aria-hidden className="size-4 sm:hidden" />
              <span className="max-sm:sr-only">Policy</span>
            </button>
            <div className="flex items-center">
              <button
                ref={runButton}
                type="button"
                aria-keyshortcuts="R"
                className={clsx(buttonClass.primary, "rounded-r-none pr-4 max-sm:px-4")}
                onClick={() => void runCheck("simulate")}
                disabled={running !== null}
              >
                {running ? "Checking…" : "Run check"}
              </button>
              <Menu.Root>
                <Menu.Trigger
                  aria-label="More ways to run a check"
                  disabled={running !== null}
                  className={clsx(buttonClass.primary, "rounded-l-none border-l border-white/20 px-3")}
                >
                  <ChevronDown aria-hidden className="size-4" />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner sideOffset={8} align="end" className="z-50">
                    <Menu.Popup className="w-[280px] origin-(--transform-origin) rounded-[12px] bg-panel p-1.5 shadow-[inset_0_0_0_1px_var(--color-line-strong)] outline-none transition-[opacity,translate] duration-200 ease-calm data-ending-style:opacity-0 data-starting-style:-translate-y-[5px] data-starting-style:opacity-0">
                      <Menu.Item
                        onClick={() => void runCheck("simulate")}
                        className="flex cursor-pointer flex-col gap-0.5 rounded-[8px] px-3 py-2.5 outline-none data-highlighted:bg-glass"
                      >
                        <span className="text-[15px] font-[420] text-ink">Simulate</span>
                        <span className="text-[13px] text-muted">Live data, virtual positions. The default.</span>
                      </Menu.Item>
                      <Menu.Item
                        onClick={() => void runCheck("propose")}
                        className="flex cursor-pointer flex-col gap-0.5 rounded-[8px] px-3 py-2.5 outline-none data-highlighted:bg-glass"
                      >
                        <span className="text-[15px] font-[420] text-ink">Propose unsigned transactions</span>
                        <span className="text-[13px] text-muted">Builds Meteora, Jupiter and memo transactions for the owner to sign.</span>
                      </Menu.Item>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            </div>
          </div>
        </div>
        <div className="mx-auto flex max-w-[1240px] flex-wrap gap-2 px-4 pb-2.5 sm:hidden">
          <StatusPill tone={session.tone}>
            <span>{session.label}</span>
            <span className="num font-[400] text-muted">{overview.marketSession.etLabel.replace(/^\w+,\s*/, "")}</span>
          </StatusPill>
          <StatusPill tone={live ? "green" : "hollow"}>{executionLabel}</StatusPill>
        </div>
      </header>

      <main ref={mainRef} id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1240px] flex-1 px-4 pt-6 pb-16 outline-none sm:px-6 sm:pt-8">
        {refreshState !== "idle" && running === null && (
          <div role={refreshState === "failed" ? "alert" : "status"} className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-panel px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-line-strong)]">
            <p className="m-0 flex items-center gap-2.5 text-[14px] text-ink">
              <i aria-hidden className={clsx("size-[7px] rounded-full", refreshState === "failed" ? "bg-coral" : "bg-lilac")} />
              {refreshState === "failed" ? "Check completed · dashboard refresh failed" : "Refreshing the view…"}
              {refreshState === "failed" && <span className="text-ink-soft max-sm:hidden">Figures below predate the check.</span>}
            </p>
            {refreshState === "failed" && (
              <button type="button" className={clsx(chipClass(false), "gap-1.5")} onClick={() => void refreshView()}>
                <RotateCw aria-hidden className="size-3.5" />
                Refresh view
              </button>
            )}
          </div>
        )}
        <Tabs.Panel value="positions" keepMounted data-view="positions" className="rise outline-none data-hidden:hidden">
          <PositionsView
            positions={positions.positions}
            session={overview.marketSession.session}
            onOpenReceipts={openReceiptsFor}
            onOpenScorecard={() => { navigate("scorecard", null); scrollTop(); }}
          />
        </Tabs.Panel>
        <Tabs.Panel value="receipts" keepMounted data-view="receipts" className="rise outline-none data-hidden:hidden">
          <ReceiptsView
            initial={props.receipts}
            pools={positions.positions}
            pool={receiptsPool}
            onPoolChange={(pool) => navigate("receipts", pool, "replace")}
            refreshKey={receiptsRefresh}
          />
        </Tabs.Panel>
        <Tabs.Panel value="scorecard" data-view="scorecard" className="rise outline-none">
          <ScorecardView scorecard={props.scorecard} />
        </Tabs.Panel>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1240px] flex-col gap-1.5 px-4 py-6 sm:px-6">
          <CoinGeckoCredit
            extra={<> · Pool configuration from the Meteora DLMM API · NYSE reference closes from Yahoo Finance</>}
          />
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            aria-keyshortcuts="Shift+/"
            className="-ml-2 inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[13px] text-ink-soft transition-colors duration-200 ease-calm hover:bg-glass hover:text-ink sm:min-h-8"
          >
            Keyboard shortcuts <kbd className="rounded-[4px] bg-glass px-1.5 font-sans text-[12px] text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)]">?</kbd>
          </button>
          <p className="m-0 text-[12px] leading-[1.5] tracking-[0.02em] text-muted">
            Replay snapshot {overview.snapshot.version} · sha256{" "}
            <span className="font-mono">{overview.snapshot.manifestSha256.slice(0, 12)}</span> · generated{" "}
            <span className="num">{overview.snapshot.generatedAt.slice(0, 10)}</span>
            {overview.snapshot.validationPassed ? " · validated" : " · validation failed"}. Figures shown are replayed or
            simulated unless live signing is enabled.
          </p>
        </div>
      </footer>

      <PolicyDrawer
        open={policyOpen}
        onOpenChange={setPolicyOpen}
        onSaved={() => void refreshView()}
        initialPolicy={props.policy}
        pools={positions.positions}
        execution={overview.execution}
      />
      <Dialog.Root open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-ground/40 transition-opacity duration-200 ease-calm data-ending-style:opacity-0 data-starting-style:opacity-0" />
          <Dialog.Viewport className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center">
            <Dialog.Popup className="w-full max-w-[380px] rounded-[12px] bg-panel p-5 shadow-[inset_0_0_0_1px_var(--color-line-strong),0_16px_48px_-12px_rgba(0,0,0,0.6)] outline-none transition-[opacity,translate] duration-200 ease-calm data-ending-style:translate-y-[4px] data-ending-style:opacity-0 data-starting-style:translate-y-[4px] data-starting-style:opacity-0">
              <div className="mb-3 flex items-center justify-between gap-4">
                <Dialog.Title className="m-0 text-[17px] font-[480] text-ink">Keyboard shortcuts</Dialog.Title>
                <Dialog.Close aria-label="Close" className={clsx(buttonClass.icon, "size-9 sm:size-9")}>
                  <X aria-hidden className="size-4" />
                </Dialog.Close>
              </div>
              <dl className="m-0 flex flex-col">
                {shortcuts.map((s) => (
                  <div key={s.keys} className="flex items-center justify-between gap-4 border-t border-line py-2.5 text-[14px]">
                    <dt className="text-ink-soft">{s.action}</dt>
                    <dd className="m-0 flex gap-1">
                      {s.keys.split(" · ").map((k) => (
                        <kbd key={k} className="num min-w-6 rounded-[4px] bg-glass px-1.5 py-0.5 text-center font-sans text-[12.5px] text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)]">{k}</kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="m-0 mt-3 text-[12.5px] leading-[1.45] text-muted">Shortcuts pause while you type in a field or a panel is open.</p>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
      <Toaster
        theme="dark"
        position="bottom-right"
        toastOptions={{
          style: {
            background: "#2b2c3c",
            color: "#ededf3",
            border: "1px solid rgba(175, 178, 206, 0.36)",
            borderRadius: "12px",
            fontFamily: "var(--font-sans)",
          },
        }}
      />
    </Tabs.Root>
  );
}
