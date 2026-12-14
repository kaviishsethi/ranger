"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Wallet, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Holding, ListedAsset, WalletInventory } from "@/lib/portfolio";
import { buttonClass, fetchJson } from "./ui";

type Key = { toBase58(): string };
type AccountListener = (key?: Key | null) => void;
interface Phantom {
  isPhantom?: boolean;
  connect(): Promise<{ publicKey: Key }>;
  signAllTransactions<T>(transactions: T[]): Promise<T[]>;
  signMessage(message: Uint8Array, display?: "utf8"): Promise<{ signature: Uint8Array }>;
  disconnect(): Promise<void>;
  on(event: "accountChanged" | "disconnect", handler: AccountListener): void;
  removeListener(event: "accountChanged" | "disconnect", handler: AccountListener): void;
}
function provider() {
  const browser = window as Window & { phantom?: { solana?: Phantom }; solana?: Phantom };
  const solana = browser.phantom?.solana ?? browser.solana;
  return solana?.isPhantom ? solana : null;
}

/** Phantom shows one approval for the whole sequence and returns the signed transactions. */
export async function signAllWithPhantom<T>(transactions: T[]): Promise<T[]> {
  const phantom = provider();
  if (!phantom) throw new Error("Phantom wasn’t detected.");
  return phantom.signAllTransactions(transactions);
}

/** Phantom shows the text and returns the wallet's ed25519 signature over its UTF-8 bytes. */
export async function signMessageWithPhantom(text: string): Promise<Uint8Array> {
  const phantom = provider();
  if (!phantom) throw new Error("Phantom wasn’t detected.");
  return (await phantom.signMessage(new TextEncoder().encode(text), "utf8")).signature;
}

export function shortAddress(address: string) {
  return address.slice(0, 4) + "…" + address.slice(-4);
}

type Selection = { symbol: string; wallet: string | null; holding?: Holding; product?: ListedAsset };
export type WalletState = ReturnType<typeof usePhantom>;

export function usePhantom() {
  const [address, setAddress] = useState<string | null>(null);
  const [inventory, setInventory] = useState<WalletInventory | null>(null);
  const [selection, select] = useState<Selection | null>(null);
  const [dialog, setDialog] = useState<{ symbol?: string; deposit?: string } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [balanceError, setBalanceError] = useState("");
  const request = useRef<AbortController | null>(null);
  const attempt = useRef(0);
  const listener = useRef<(() => void) | null>(null);

  async function readBalances(owner: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setInventory(null);
    setBalanceError("");
    try {
      const result = await fetchJson<WalletInventory & { address: string }>("/api/wallet", {
        method: "POST", body: JSON.stringify({ address: owner }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]),
      });
      if (result.address !== owner) throw new Error();
      if (!controller.signal.aborted) setInventory(result);
    } catch {
      if (!controller.signal.aborted) setBalanceError("Couldn’t read your Solana balances.");
    }
  }

  function close() {
    attempt.current++;
    setConnecting(false);
    setDialog(null);
    setError("");
    setMissing(false);
  }

  function detach() {
    listener.current?.();
    listener.current = null;
    request.current?.abort();
    setAddress(null);
    setInventory(null);
    setBalanceError("");
    select(current => current?.wallet ? null : current);
    close();
  }

  useEffect(() => () => {
    attempt.current++;
    listener.current?.();
    request.current?.abort();
  }, []);

  async function connect() {
    const phantom = provider();
    setMissing(!phantom);
    setError("");
    if (!phantom) return;
    const id = ++attempt.current;
    setConnecting(true);
    try {
      const { publicKey } = await phantom.connect();
      if (attempt.current !== id) return;
      const owner = publicKey.toBase58();
      const changed: AccountListener = key => {
        if (!key) return detach();
        const next = key.toBase58();
        select(current => current?.wallet && current.wallet !== next ? null : current);
        setAddress(next);
        void readBalances(next);
      };
      phantom.on("accountChanged", changed);
      phantom.on("disconnect", detach);
      listener.current = () => {
        phantom.removeListener("accountChanged", changed);
        phantom.removeListener("disconnect", detach);
      };
      setAddress(owner);
      void readBalances(owner);
      if (dialog?.symbol) select({ symbol: dialog.symbol, wallet: owner });
      close();
    } catch {
      if (attempt.current === id) {
        setError("Phantom didn’t connect. Approve the request in your wallet to continue.");
        setConnecting(false);
      }
    }
  }

  function simulate(symbol: string) {
    close();
    select({ symbol, wallet: null });
  }

  return {
    address, inventory, balances: inventory?.balances, balanceError, selection, select, dialog, connecting, missing, error, connect, close, simulate,
    refresh: () => address && void readBalances(address),
    open: () => setDialog({}),
    connectToDeposit: (pool: string) => setDialog({ deposit: pool }),
    research: (product: ListedAsset) => select({ symbol: product.symbol, product, wallet: null }),
    manage: (holding: Holding) => { if (address) select({ symbol: holding.symbol, wallet: address, holding }); },
    plan: (symbol: string) => address ? select({ symbol, wallet: address }) : setDialog({ symbol }),
    disconnect: () => {
      detach();
      void provider()?.disconnect().catch(() => setError("Disconnect Ranger in Phantom to revoke access."));
    },
  };
}

export function WalletButton({ wallet }: { wallet: WalletState }) {
  const { address, dialog, connecting, missing, error } = wallet;
  return <>
    <button type="button" className={buttonClass.primary + " connect-wallet"} onClick={() => wallet.open()} aria-haspopup="dialog">
      <Wallet size={16} aria-hidden />{address ? shortAddress(address) : "Connect wallet"}
    </button>
    <Dialog.Root open={!!dialog} onOpenChange={open => { if (!open) wallet.close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-ink/35" />
        <Dialog.Popup className="wallet-popup">
          <Dialog.Close aria-label="Close" className="absolute top-3 right-3 grid size-10 cursor-pointer place-items-center"><X size={18}/></Dialog.Close>
          <Dialog.Title className="text-2xl font-semibold tracking-tight text-ink">
            {address ? "Phantom wallet" : dialog?.symbol ? "Plan for " + dialog.symbol : dialog?.deposit ? "Connect to deposit" : "Connect a wallet"}
          </Dialog.Title>
          <Dialog.Description className="text-sm text-ink-soft">
            {address ? "Disconnecting leaves any saved plan in place." : dialog?.deposit ? `Connect Phantom to deposit into ${dialog.deposit}. Connecting shares only your public address; the deposit itself waits for your approval.` : "Ranger reads your public Solana balances and checks Meteora pools for supported holdings. Connecting can’t move funds or sign transactions."}
          </Dialog.Description>
          {address ? <>
            <p className="rounded-lg bg-wash p-3 font-mono text-sm break-all">{address}</p>
            <button className={buttonClass.secondary} onClick={() => { wallet.refresh(); wallet.close(); }}>Refresh balances</button>
            <button className={buttonClass.primary} onClick={wallet.disconnect}>Disconnect</button>
          </> : <>
            {missing && <p className="text-sm" role="status">Phantom wasn’t detected. Open Ranger in Phantom’s browser or <a href="https://phantom.app/download" target="_blank" rel="noopener noreferrer" className={buttonClass.link}>install Phantom</a> and reload this page.</p>}
            {error && <p role="alert" className="plan-error">{error}</p>}
            <button className={buttonClass.primary} disabled={connecting} onClick={wallet.connect}>
              <Wallet size={18} aria-hidden />{connecting ? "Waiting for Phantom…" : missing ? "Retry Phantom" : "Connect Phantom"}
            </button>
            {dialog?.symbol && <button className={buttonClass.secondary} onClick={() => wallet.simulate(dialog.symbol!)}>
              Simulate with {dialog.symbol}
            </button>}
          </>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
