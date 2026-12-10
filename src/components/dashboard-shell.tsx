"use client";

import { Menu } from "@base-ui/react/menu";
import { Tabs } from "@base-ui/react/tabs";
import clsx from "clsx";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast, Toaster } from "sonner";
import { PolicyDrawer } from "./policy-drawer";
import { PositionsView } from "./positions-view";
import { ReceiptsView } from "./receipts-view";
import { ScorecardView } from "./scorecard-view";
import type { Overview, Policy, PositionsPayload, ReceiptsPayload, RunResult, Scorecard } from "./types";
import { buttonClass, CoinGeckoCredit, fetchJson, Mark, StatusPill, type Tone } from "./ui";

type View = "positions" | "receipts" | "scorecard";
type RunMode = "simulate" | "propose";

const sessionPill: Record<Overview["marketSession"]["session"], { label: string; tone: Tone }> = {
  regular: { label: "NYSE Open", tone: "green" },
  pre: { label: "Pre-market", tone: "lilac" },
  post: { label: "After hours", tone: "lilac" },
  closed_overnight: { label: "NYSE Closed · Overnight", tone: "neutral" },
  closed_weekend: { label: "NYSE Closed · Weekend", tone: "amber" },
  closed_holiday: { label: "NYSE Closed · Holiday", tone: "amber" },
};

const tabs: { value: View; label: string }[] = [
  { value: "positions", label: "Positions" },
  { value: "receipts", label: "Receipts" },
  { value: "scorecard", label: "Scorecard" },
];

export function DashboardShell(props: {
  overview: Overview;
  positions: PositionsPayload;
  receipts: ReceiptsPayload;
  scorecard: Scorecard;
  policy: Policy;
}) {
  const [overview, setOverview] = useState(props.overview);
  const [positions, setPositions] = useState(props.positions);
  const [view, setView] = useState<View>("positions");
  const [receiptsPool, setReceiptsPool] = useState<string | null>(null);
  const [receiptsRefresh, setReceiptsRefresh] = useState(0);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [running, setRunning] = useState<RunMode | null>(null);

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
      await refreshDashboard();
      setReceiptsRefresh((n) => n + 1);
    } catch {
      // The toast already reports the failure.
    } finally {
      setRunning(null);
    }
  }

  function openReceiptsFor(poolAddress: string) {
    setReceiptsPool(poolAddress);
    setView("receipts");
    // CSS scroll-behavior does not reach a scripted smooth scroll, so reduced motion is checked here.
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
  }

  const session = sessionPill[overview.marketSession.session];
  const live = overview.execution.liveTradingEnabled && overview.execution.privyConfigured;
  const executionLabel = !live ? "Sim & Replay" : overview.execution.allowTokenizedStocksLive ? "Live enabled" : "Live · Crypto only";

  return (
    <Tabs.Root value={view} onValueChange={(value) => setView(value as View)} className="flex min-h-dvh flex-col">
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
            <button type="button" className={clsx(buttonClass.glass, "max-sm:w-11 max-sm:px-0")} onClick={() => setPolicyOpen(true)} aria-label="Policy">
              <SlidersHorizontal aria-hidden className="size-4 sm:hidden" />
              <span className="max-sm:sr-only">Policy</span>
            </button>
            <div className="flex items-center">
              <button
                type="button"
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

      <main className="mx-auto w-full max-w-[1240px] flex-1 px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
        <Tabs.Panel value="positions" keepMounted className="rise outline-none data-hidden:hidden">
          <PositionsView positions={positions.positions} session={overview.marketSession.session} onOpenReceipts={openReceiptsFor} />
        </Tabs.Panel>
        <Tabs.Panel value="receipts" keepMounted className="rise outline-none data-hidden:hidden">
          <ReceiptsView
            initial={props.receipts}
            pools={positions.positions}
            pool={receiptsPool}
            onPoolChange={setReceiptsPool}
            refreshKey={receiptsRefresh}
          />
        </Tabs.Panel>
        <Tabs.Panel value="scorecard" className="rise outline-none">
          <ScorecardView scorecard={props.scorecard} />
        </Tabs.Panel>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1240px] flex-col gap-1.5 px-4 py-6 sm:px-6">
          <CoinGeckoCredit
            extra={<> · Pool configuration from the Meteora DLMM API · NYSE reference closes from Yahoo Finance</>}
          />
          <p className="text-[12px] leading-[1.5] tracking-[0.02em] text-muted">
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
        onSaved={() => void refreshDashboard().catch(() => undefined)}
        initialPolicy={props.policy}
        pools={positions.positions}
        execution={overview.execution}
      />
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
