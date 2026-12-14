"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import { X } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useState } from "react";
import { cryptoMajor } from "@/lib/crypto-majors";
import { usdCompact } from "@/lib/format";
import type { ManagedMove, ManagedStatus } from "@/server/managed";
import { buttonClass, fetchJson } from "./ui";
import { signAllWithPhantom, type WalletState } from "./wallet";

type Prepared = { move: ManagedMove | null; note?: string | null };
type Sent = { signatures: string[]; failure: string | null; positions: string[] };
export type Outcome = { tone: "ok" | "error"; text: string; signature?: string };
/** A pool Ranger can take deposits into, with its two token mints. */
export type DepositPool = { address: string; name: string; tokenX: string; tokenY: string };

// Solana RPC fees plus a margin; the server checks the real requirement, including position rent.
const SOL_KEEP = 0.05;
const SOL_MINT = "So11111111111111111111111111111111111111112";

const post = <T,>(body: object) => fetchJson<T>("/api/managed", { method: "POST", body: JSON.stringify(body) });
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const price = (value: number) => value.toPrecision(5);

/**
 * Builds the move fresh (blockhashes expire in about a minute), has Phantom sign the whole sequence once,
 * adds the signatures of brand-new position accounts, then lets the server send it in order.
 */
async function approve(owner: string, poolAddress: string, prepare: (signers: string[]) => Promise<Prepared>): Promise<Outcome> {
  const keys = Array.from({ length: 4 }, () => Keypair.generate());
  const signers = keys.map((key) => key.publicKey.toBase58());
  const { move, note } = await prepare(signers);
  if (!move) return { tone: "error", text: note ?? "Nothing to approve right now." };
  const signed = await signAllWithPhantom(move.transactions.map((tx) => VersionedTransaction.deserialize(fromBase64(tx.base64Tx))));
  for (const tx of signed) {
    const required = tx.message.staticAccountKeys.slice(0, tx.message.header.numRequiredSignatures);
    const extra = keys.filter((key) => required.some((account) => account.equals(key.publicKey)));
    if (extra.length) tx.sign(extra);
  }
  const sent = await post<Sent>({ action: "send", owner, poolAddress, signers, transactions: signed.map((tx) => toBase64(tx.serialize())) });
  return sent.failure
    ? { tone: "error", text: sent.failure, signature: sent.signatures.at(-1) }
    : { tone: "ok", text: `Done: ${sent.signatures.length} transactions confirmed.`, signature: sent.signatures.at(-1) };
}

function message(error: unknown) {
  return error instanceof Error && error.message ? error.message : "Something went wrong. Try again.";
}

export function useManaged(owner: string | null) {
  // Results carry the wallet they belong to, so a late reply for a previous wallet is ignored.
  const [state, setState] = useState<{ owner: string | null; statuses: ManagedStatus[] | null; error: string }>(
    { owner: null, statuses: null, error: "" });
  const refresh = useCallback(async () => {
    if (!owner) return;
    try {
      const signers = Array.from({ length: 4 }, () => Keypair.generate().publicKey.toBase58());
      const statuses = await post<ManagedStatus[]>({ action: "check", owner, signers });
      setState({ owner, statuses, error: "" });
    } catch (failure) {
      setState((previous) => ({ owner, statuses: previous.owner === owner ? previous.statuses : null, error: message(failure) }));
    }
  }, [owner]);
  useEffect(() => {
    if (!owner) return;
    void refresh();
    // The agent re-checks every five minutes while the page is open.
    const timer = setInterval(() => void refresh(), 300_000);
    return () => clearInterval(timer);
  }, [owner, refresh]);
  const mine = state.owner === owner;
  return { owner, statuses: mine ? state.statuses : null, error: mine ? state.error : "", refresh };
}
export type Managed = ReturnType<typeof useManaged>;

function Result({ outcome }: { outcome: Outcome | null }) {
  if (!outcome) return null;
  return <p role={outcome.tone === "error" ? "alert" : "status"} className={outcome.tone === "error" ? "plan-error" : "plan-note"}>
    {outcome.text}{outcome.signature && <> <a className={buttonClass.link} href={"https://solscan.io/tx/" + outcome.signature}
      target="_blank" rel="noopener noreferrer">View on Solscan</a></>}
  </p>;
}

const moveHeadline: Record<string, string> = {
  open: "open a new range", reenter_open: "re-open your range", recenter: "move your range to follow the price",
  widen_pre_close: "widen your range", exit_danger: "exit to tokens in your wallet", close: "exit to tokens in your wallet",
  park_weekend: "step aside until the market reopens", park_session: "step aside until the market reopens",
};

function ManagedCard({ status, managed }: { status: ManagedStatus; managed: Managed }) {
  const [busy, setBusy] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const owner = managed.owner!;
  async function run(label: string, prepare: (signers: string[]) => Promise<Prepared>) {
    setBusy(label);
    setOutcome(null);
    try {
      setOutcome(await approve(owner, status.poolAddress, prepare));
    } catch (failure) {
      setOutcome({ tone: "error", text: message(failure) });
    } finally {
      setBusy("");
      void managed.refresh();
    }
  }
  const rebuild = async (signers: string[]) => {
    const fresh = await post<ManagedStatus[]>({ action: "check", owner, signers });
    const match = fresh.find((s) => s.poolAddress === status.poolAddress);
    return { move: match?.move ?? null, note: match?.note ?? "The agent no longer recommends a move." };
  };
  return <li className="managed-card">
    <div className="managed-head">
      <strong>{status.name}</strong>
      <span className={status.inRange ? "text-accent" : "text-coral"}>{status.inRange ? "In range" : "Out of range"}</span>
    </div>
    <p className="managed-figures">
      <span>{usdCompact(status.valueUsd)}</span>
      <span>Range {price(status.lowerPrice)}–{price(status.upperPrice)}</span>
      <span>Price {price(status.price)}</span>
    </p>
    {status.move ? <div>
      <p><strong>Ranger recommends: {moveHeadline[status.move.kind] ?? "a change to your position"}.</strong></p>
      <details><summary>Agent’s reasoning</summary><p>{status.move.reason}</p></details>
    </div> : <p>{status.note ?? "Holding. No move needed."}</p>}
    <div className="managed-actions">
      {status.move && <button className={buttonClass.primary} disabled={!!busy} onClick={() => run("approve", rebuild)}>
        {busy === "approve" ? "Waiting for Phantom…" : "Approve in Phantom"}
      </button>}
      <button className={buttonClass.secondary} disabled={!!busy}
        onClick={() => run("withdraw", () => post<Prepared>({ action: "withdraw", owner, poolAddress: status.poolAddress }))}>
        {busy === "withdraw" ? "Waiting for Phantom…" : "Withdraw"}
      </button>
    </div>
    <Result outcome={outcome} />
  </li>;
}

export function ManagedPanel({ managed }: { managed: Managed }) {
  const heading = useId();
  const { statuses, error } = managed;
  if (!managed.owner || (!error && !statuses?.length)) return null;
  return <section className="managed" data-deposits tabIndex={-1} aria-labelledby={heading}>
    <div className="market-title"><h2 id={heading}>Your deposits</h2>
      <button className={buttonClass.link + " text-sm"} onClick={() => void managed.refresh()}>Check now</button></div>
    <p className="text-sm text-muted">Ranger re-checks these positions every five minutes while this page is open. Every rebalance or exit waits for your approval in Phantom.</p>
    {error && <p role="alert" className="plan-error">{error}</p>}
    <ul>{statuses?.map((status) => <ManagedCard key={status.poolAddress} status={status} managed={managed} />)}</ul>
  </section>;
}

const Deposits = createContext<{ managed: Managed; deposit: (pool: DepositPool) => void } | null>(null);

/** One deposit flow for every view: Deposit asks Phantom to connect first when needed, then opens the dialog. */
export function DepositProvider({ wallet, children }: { wallet: WalletState; children: ReactNode }) {
  const managed = useManaged(wallet.address);
  const [pool, setPool] = useState<DepositPool | null>(null);
  // Closing the connect dialog without connecting cancels the pending deposit.
  if (pool && !wallet.address && !wallet.dialog) setPool(null);
  const deposit = (next: DepositPool) => {
    setPool(next);
    if (!wallet.address) wallet.connectToDeposit(next.name);
  };
  return <Deposits value={{ managed, deposit }}>
    {children}
    {pool && wallet.address && <DepositDialog key={pool.address} pool={pool} wallet={wallet} managed={managed} onClose={() => setPool(null)} />}
  </Deposits>;
}

export function useDeposits() {
  const value = useContext(Deposits);
  if (!value) throw new Error("useDeposits needs a DepositProvider.");
  return value;
}

const fmt = (value: number, digits = 4) => Number(value.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });

/** Scrolls to the deposits panel on whichever tab is showing. */
function showDeposits() {
  const panel = Array.from(document.querySelectorAll<HTMLElement>("[data-deposits]")).find((el) => el.offsetParent);
  panel?.scrollIntoView({ behavior: "smooth", block: "start" });
  panel?.focus({ preventScroll: true });
}

function PlanSummary({ move, pool, amount, symbol }: {
  move: ManagedMove; pool: { tokenX: { symbol: string }; tokenY: { symbol: string } }; amount: number; symbol: string;
}) {
  const plan = move.plan;
  const rentUsd = plan?.solUsd ? move.rentSol * plan.solUsd : null;
  // Rent is refunded on withdrawal, but a small deposit should not lock more than it earns on.
  const heavyRent = plan && rentUsd !== null && rentUsd > plan.valueUsd * 0.25;
  return <div className="deposit-preview">
    <dl>
      <div><dt>You deposit</dt><dd>{fmt(amount, 6)} {symbol}{plan && <> · ≈ {usdCompact(plan.valueUsd)}</>}</dd></div>
      {plan && <div><dt>Earns fees while</dt><dd>{pool.tokenX.symbol} is {price(plan.lowerPrice)}–{price(plan.upperPrice)} {pool.tokenY.symbol}</dd></div>}
      <div><dt>Refundable rent</dt><dd>{fmt(move.rentSol, 3)} SOL{rentUsd !== null && <> · ≈ {usdCompact(rentUsd)}</>}</dd></div>
      <div><dt>Approval</dt><dd>Once in Phantom ({move.transactions.length} transactions)</dd></div>
    </dl>
    {heavyRent && <p className="deposit-warning">The rent is large next to this deposit. You get it back when you withdraw, but a bigger deposit, or a pool with wider price steps, uses it better.</p>}
    <details><summary>Agent’s reasoning</summary><p>{move.reason}</p></details>
  </div>;
}

function DepositDialog({ pool: target, wallet, managed, onClose }: {
  pool: DepositPool; wallet: WalletState; managed: Managed; onClose: () => void;
}) {
  const poolAddress = target.address;
  const major = (mint: string) => ({ address: mint, symbol: cryptoMajor(mint)?.symbol ?? mint.slice(0, 4) });
  const pool = { name: target.name, tokenX: major(target.tokenX), tokenY: major(target.tokenY) };
  const balance = (mint: string) => wallet.balances?.[mint] ?? 0;
  const [token, setToken] = useState<"x" | "y">(balance(pool.tokenX.address) > 0 || !balance(pool.tokenY.address) ? "x" : "y");
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<(Prepared & { amount?: number }) | null>(null);
  const [busy, setBusy] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const asset = token === "x" ? pool.tokenX : pool.tokenY;
  const held = balance(asset.address);
  const max = Math.max(0, held - (asset.address === SOL_MINT ? SOL_KEEP : 0));
  const value = Number(amount);
  const invalid = !amount ? "" : !(value > 0) ? "Enter an amount above zero." : value > held ? `More than your ${fmt(held)} ${asset.symbol}.` : "";
  const owner = wallet.address!;
  // The server may shrink a SOL deposit to leave room for rent; approval uses the amount it planned.
  const planned = preview?.amount ?? value;
  const request = (size: number) => (signers: string[]) =>
    post<Prepared & { amount?: number }>({ action: "deposit", owner, poolAddress, mint: asset.address, amount: size, signers });
  const edit = (next: string) => { setAmount(next); setPreview(null); setOutcome(null); };

  async function review() {
    setBusy("review");
    setOutcome(null);
    try {
      setPreview(await request(value)(Array.from({ length: 4 }, () => Keypair.generate().publicKey.toBase58())));
    } catch (failure) {
      setPreview({ move: null, note: message(failure) });
    } finally {
      setBusy("");
    }
  }
  async function deposit() {
    setBusy("deposit");
    try {
      const result = await approve(owner, poolAddress, request(planned));
      setOutcome(result);
      if (result.tone === "ok") { setPreview(null); wallet.refresh(); }
    } catch (failure) {
      setOutcome({ tone: "error", text: message(failure) });
    } finally {
      setBusy("");
      void managed.refresh();
    }
  }
  const done = outcome?.tone === "ok";

  return <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-40 bg-ink/35" />
      <Dialog.Popup className="wallet-popup">
        <Dialog.Close aria-label="Close" className="absolute top-3 right-3 grid size-10 cursor-pointer place-items-center"><X size={18} /></Dialog.Close>
        <Dialog.Title className="text-2xl font-semibold tracking-tight text-ink">Deposit into {pool.name}</Dialog.Title>
        <Dialog.Description className="text-sm text-ink-soft">
          Ranger opens a price range sized to recent volatility and moves it when the price leaves.
        </Dialog.Description>
        {done ? <>
          <Result outcome={outcome} />
          <button className={buttonClass.primary} onClick={() => { onClose(); requestAnimationFrame(showDeposits); }}>View your deposit</button>
        </> : <>
          <div className="deposit-token" role="radiogroup" aria-label="Token to deposit">
            {(["x", "y"] as const).map((side) => {
              const t = side === "x" ? pool.tokenX : pool.tokenY;
              return <button key={side} role="radio" aria-checked={token === side}
                className={token === side ? buttonClass.primary : buttonClass.secondary}
                onClick={() => { setToken(side); edit(""); }}>
                {t.symbol} · {fmt(balance(t.address))}
              </button>;
            })}
          </div>
          <label className="deposit-amount">
            <span>Amount</span>
            <span className="deposit-input" data-invalid={!!invalid || undefined}>
              <input inputMode="decimal" value={amount} placeholder="0.0" aria-label={"Amount of " + asset.symbol}
                aria-invalid={!!invalid} onChange={(e) => edit(e.target.value.replace(/[^0-9.]/g, ""))} />
              <span className="deposit-unit">{asset.symbol}</span>
              <button type="button" className="deposit-max" onClick={() => edit(String(Number(max.toFixed(6))))}>Max</button>
            </span>
            {invalid && <span role="alert" className="text-coral">{invalid}</span>}
          </label>
          {preview && (preview.move ? <>
            {preview.amount !== undefined && preview.amount < value && <p className="plan-note">
              Adjusted to {fmt(preview.amount, 6)} SOL to leave room for the refundable rent and fees.
            </p>}
            <PlanSummary move={preview.move} pool={pool} amount={planned} symbol={asset.symbol} />
          </> : <p role="alert" className="plan-error">{preview.note}</p>)}
          <Result outcome={outcome} />
          {preview?.move ? <button className={buttonClass.primary} disabled={!!busy} onClick={deposit}>
            {busy === "deposit" ? "Waiting for Phantom…" : "Approve in Phantom"}
          </button> : <button className={buttonClass.primary} disabled={!!busy || !(value > 0) || !!invalid} onClick={review}>
            {busy === "review" ? "Asking the agent…" : "Review deposit"}
          </button>}
          <ul className="deposit-next">
            <li>While this page is open, Ranger checks your range every five minutes.</li>
            <li>Every rebalance or exit asks for your approval in Phantom. Withdraw any time.</li>
            <li>Liquidity can end up worth less than simply holding.</li>
          </ul>
        </>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
