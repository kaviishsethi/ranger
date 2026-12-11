"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PortfolioRequest, PortfolioView as View } from "@/lib/portfolio";
import type { RuntimeProposal } from "@/server/runtime-store";
import { ArrowLeft } from "lucide-react";
import type { StockHistory } from "@/server/stock-history";
import { shortAddress, type WalletState } from "./wallet";
import { Explore } from "./explore";
import { PortfolioPlan } from "./portfolio-plan";
import { PortfolioSetup } from "./portfolio-setup";
import { buttonClass, FetchError, fetchJson, fieldClass } from "./ui";

const endpoint = "/api/portfolio";
type PortfolioResponse = View & { proposals?: Record<string, RuntimeProposal> };

function downloadProposals(result: PortfolioResponse) {
  const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `ranger-${result.portfolio?.symbol}-proposals.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PortfolioView({ stocks, wallet }: { stocks: StockHistory[]; wallet: WalletState }) {
  const [exploring, setExploring] = useState(false);
  const { selection, select } = wallet;
  const [data, setData] = useState<PortfolioResponse | null>(null);
  const [busy, setBusy] = useState<PortfolioRequest["action"] | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [authorized, setAuthorized] = useState(false);
  const token = useRef("");
  const ownerField = useRef<HTMLInputElement>(null);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchJson<PortfolioResponse>(endpoint, { signal: controller.signal }).then((next) => {
      if (!controller.signal.aborted) setData(next);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [reload]);

  const submit = useCallback(async (request: PortfolioRequest) => {
    if (pending.current) return;
    const credential = ownerField.current?.value.trim() || token.current;
    pending.current = true;
    setBusy(request.action);
    setError("");
    try {
      const next = await fetchJson<PortfolioResponse>(endpoint, {
        method: "POST", body: JSON.stringify(request),
        headers: credential ? { Authorization: `Bearer ${credential}` } : {},
      });
      token.current = next.portfolio && next.ownerTokenRequired ? credential : "";
      setAuthorized(!!token.current);
      setData(next);
      if (request.action === "start" || request.action === "reset") {
        select(null);
        setExploring(false);
      }
    } catch (err) {
      if (err instanceof FetchError && [401, 403, 409].includes(err.status)) {
        token.current = "";
        setAuthorized(false);
        if (err.status === 409) {
          setData(null);
          setReload((n) => n + 1);
        }
      }
      setError(err instanceof Error ? err.message : "Couldn’t update the plan. Try again.");
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }, [select]);

  const plan = data?.portfolio;
  const mismatch = plan?.mode === "wallet" && data?.owner !== wallet.address;
  const locked = !!data?.ownerTokenRequired && !authorized;
  // Only check on a timer. Bind every follow-up to this plan, even if another tab starts a new one.
  useEffect(() => {
    if (!data || !plan || busy || mismatch || locked || plan.stoppedAt || plan.status === "stopped") return;
    const timer = setTimeout(() => void submit({ action: "check", id: plan.id }), data.checkIntervalMs);
    return () => clearTimeout(timer);
  }, [data, plan, busy, mismatch, locked, submit]);

  const stopped = plan?.stoppedAt || plan?.status === "stopped";
  const canCheck = !stopped || (plan?.mode === "wallet" && !plan.watchOnly);
  const alert = error && <p role="alert" className="plan-error">{error}</p>;
  if (!data) return <div className="plan-setup" role="status">{error ? <>
    {alert}
    <button type="button" className={buttonClass.secondary} onClick={() => { setError(""); setReload((n) => n + 1); }}>Retry</button>
  </> : "Loading your plan…"}</div>;

  const access = locked && <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
    Owner token
    <input ref={ownerField} type="password" autoComplete="off" className={fieldClass} required placeholder="For this page only" />
  </label>;
  if ((!plan && !selection) || (plan && exploring)) return <>
    {alert}
    <Explore data={data} stocks={stocks} wallet={wallet} resume={() => setExploring(false)} />
  </>;
  if (!plan && selection) return (
    <PortfolioSetup key={selection.wallet ?? "simulation"} data={data} busy={!!busy} wallet={wallet} selection={selection}
      back={() => { select(null); setError(""); }}
      onStart={input => void submit({ action: "start", ...input, wallet: selection.wallet })}>
      {access}
      {alert}
    </PortfolioSetup>
  );
  if (!plan) return null;
  const back = <button className="plan-back" onClick={() => setExploring(true)}><ArrowLeft size={16} />Explore</button>;
  if (mismatch && data.owner) return <div className="plan-setup">
    {back}
    <h1 id="heading-portfolio" tabIndex={-1} className="mb-3 text-2xl font-semibold text-ink">{plan.symbol} plan</h1>
    <p className="mb-5 text-sm">Connect {shortAddress(data.owner)} to resume checks. {wallet.address && "Switch accounts in Phantom or disconnect first."}</p>
    <button className={buttonClass.primary} onClick={wallet.open}>{wallet.address ? "Manage wallet" : "Connect wallet"}</button>
  </div>;
  return <>
    {back}
    <PortfolioPlan key={plan.id} plan={plan} data={data} busy={busy} locked={locked} resetAccess={!canCheck && access}
      onAction={(action) => void submit({ action, id: plan.id })}>
      {locked && canCheck && <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => {
        e.preventDefault();
        void submit({ action: "check", id: plan.id });
      }}>
        {access}
        <button type="submit" className={buttonClass.secondary} disabled={!!busy}>
          {busy ? "Checking…" : stopped ? "Refresh withdrawals" : "Resume checks"}
        </button>
      </form>}
      {alert}
      {plan.mode === "wallet" && data.owner && data.proposals && !error &&
        Object.values(data.proposals).some((p) => p.transactions.length > 0) && (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={buttonClass.secondary} disabled={!!busy} onClick={() => downloadProposals(data)}>
              Download proposals
            </button>
            <span className="text-sm text-muted">Unsigned transactions for {data.owner.slice(0, 5)}…{data.owner.slice(-5)} · JSON</span>
          </div>
        )}
    </PortfolioPlan>
  </>;
}
