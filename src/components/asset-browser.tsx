import { ArrowRight, ChevronDown, Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { AssetDirectory, Holding, ListedAsset, PortfolioCandidate, PortfolioView } from "@/lib/portfolio";
import { hasCryptoReplay, withCryptoMajors } from "@/lib/crypto-majors";
import { solUsd } from "@/lib/pools";
import saved from "../../data/assets/solana.json";
import { usdCompact } from "@/lib/format";
import { AssetIcon, units } from "./portfolio-setup";
import { DepositDialog, ManagedPanel, useManaged } from "./managed";
import { buttonClass, fetchJson } from "./ui";
import { shortAddress, type WalletState } from "./wallet";

type Screen = { rows: PortfolioCandidate[]; live: boolean; strategy: "research" | "test" | "idle" } | "error" | "loading";

async function screen(mint: string, signal: AbortSignal): Promise<Screen> {
  try {
    return await fetchJson("/api/assets/screen?mint=" + encodeURIComponent(mint), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
    });
  } catch {
    return "error";
  }
}

function assessment(result?: Screen) {
  if (!result || result === "loading") return "Checking pools…";
  if (result === "error") return "Check unavailable";
  const n = result.rows.length;
  return n ? n + (n === 1 ? " pool" : " pools") : "No pools found";
}

function guidance(result: Screen | undefined, replay: boolean) {
  if (!replay && result && typeof result === "object" && !result.live) return "Test this asset against holding using the saved trading history.";
  if (!replay) return "Ranger can build a historical replay for this asset and test a strategy against holding. Research leaves your balance untouched.";
  if (!result || typeof result === "string") return "Entry requires a successful pool check and a verified strategy.";
  if (result.strategy === "test") return "A pool passed screening. Set limits to test a liquidity strategy against holding before any allocation.";
  return "Stay idle. No venue cleared the liquidity, fee and policy checks for strategy testing.";
}

const flags: Record<string, string> = {
  thin_tvl: "Low liquidity", stale_prints: "Sparse trading", drought_chronic: "Frequent volume droughts",
  low_fee_lvr: "Low fees relative to risk", config_unverified: "Unverified fees", short_history: "Short history",
  exit_cost_high: "High exit costs", stock_spread_high: "Large price gaps", known_dead: "Depleted pool",
  liquidity_outflow: "Liquidity leaving", regime_shift: "Volume declining", fee_lvr_unmeasured: "Fee coverage unknown",
  stock_spread_unmeasured: "Stock spread unknown",
};

type Deposit = ((row: PortfolioCandidate) => void) | undefined;

function PoolEvidence({ result, retry, deposit }: { result?: Screen; retry: () => void; deposit: Deposit }) {
  if (result === "error") return <p role="alert">The pool check failed. <button className={buttonClass.link} onClick={retry}>Retry</button></p>;
  if (!result || result === "loading") return <p role="status">Checking Meteora liquidity, fees and recent trading…</p>;
  return <>
    <p>{result.live ? "Live Meteora pools · CoinGecko" : "Historical replay snapshot"}</p>
    {result.rows.length === 0 && <p>No matching Meteora pool appeared in this scan.</p>}
    {result.rows.map(row => <div key={row.poolAddress} className={"venue-line" + (deposit ? " with-action" : "")}>
      <a className={buttonClass.link} href={"https://www.geckoterminal.com/solana/pools/" + encodeURIComponent(row.poolAddress)}
        target="_blank" rel="noopener noreferrer" title={row.poolAddress}>{row.poolName}</a>
      <span>{row.tvlUsd == null ? "Liquidity unknown" : usdCompact(row.tvlUsd) + " liquidity"}</span>
      <span>{row.lpFeeRate == null ? "LP fee unknown" : Number((100 * row.lpFeeRate).toFixed(4)) + "% LP fee"}</span>
      <span>{row.tier === "avoid" && <strong className="text-coral">Avoid · </strong>}{row.risks?.map(f => flags[f]).filter(Boolean).slice(0, 2).join(" · ") || row.reason}</span>
      {deposit && (row.manageable
        ? <button className={buttonClass.secondary} onClick={() => deposit(row)}>Deposit</button>
        : <span className="text-muted">Research only</span>)}
    </div>)}
  </>;
}

function AssetRow({ asset, holding, wallet, data, automatic, deposit }: {
  asset: ListedAsset; holding?: Holding; wallet: WalletState; data: PortfolioView; automatic?: Screen; deposit: Deposit;
}) {
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState<Screen>();
  const [attempt, setAttempt] = useState(0);
  const tracked = data.assets.find(a => a.mint === asset.mint);
  const canScan = data.livePrices || !!tracked || hasCryptoReplay(asset.mint);
  const result = manual ?? automatic;
  const pending = holding && !automatic;
  const balance = wallet.balances?.[asset.mint];
  const owned = wallet.inventory?.holdings.find(a => a.mint === asset.mint);
  useEffect(() => {
    if (!open || !canScan || (holding && !attempt)) return;
    const controller = new AbortController();
    screen(asset.mint, controller.signal).then(value => {
      if (!controller.signal.aborted) setManual(value);
    });
    return () => controller.abort();
  }, [asset.mint, open, attempt, canScan, holding]);

  return <li className="directory-item">
    <button type="button" className="directory-row" aria-expanded={open} onClick={() => setOpen(!open)}>
      <AssetIcon symbol={asset.symbol} size={38} />
      <span className="product-name"><strong>{asset.name}</strong><small>{asset.symbol} · {shortAddress(asset.mint)}</small></span>
      {holding && balance != null && <span className="product-units">{holding.precisionLimited && "≈ "}{units(holding.displayAmount ?? balance)} {asset.symbol}</span>}
      <span className="pool-count">{!canScan ? "Offline" : result || pending || open ? assessment(result) : "Find pools"}</span>
      <ChevronDown size={17} aria-hidden />
    </button>
    {open && <div className="asset-detail">
      <a href={"https://solscan.io/token/" + asset.mint} target="_blank" rel="noopener noreferrer" className={buttonClass.link}>{asset.mint}</a>
      {asset.mint === solUsd.tokenX.address && <p>Wallet balances include native SOL and wrapped SOL. Pools use wrapped SOL.</p>}
      {owned?.displayAmount !== undefined && balance != null && <p>Unscaled balance for plan limits · {units(balance)} {asset.symbol}</p>}
      {canScan ? <PoolEvidence result={result} deposit={deposit} retry={() => { setManual("loading"); setAttempt(n => n + 1); }} /> :
        <p>Live pool discovery requires a CoinGecko key.</p>}
      <div className="asset-choice">
        {canScan && <p>{guidance(result, !!tracked)}</p>}
        {!data.portfolio && (owned && data.livePrices ? <button className={buttonClass.primary} onClick={() => wallet.manage(owned)}>
          {tracked ? "Set limits" : "Research strategy"} <ArrowRight size={15} />
        </button> : tracked ? <button className={buttonClass.secondary} onClick={() => wallet.simulate(asset.symbol)}>Simulate {asset.symbol}</button> :
          canScan && <button className={buttonClass.secondary} onClick={() => wallet.research(asset)}>{data.livePrices ? "Research strategy" : "Run saved replay"}</button>)}
      </div>
    </div>}
  </li>;
}

function Holdings({ wallet, data, deposit }: { wallet: WalletState; data: PortfolioView; deposit: Deposit }) {
  const [results, setResults] = useState<Record<string, Screen>>({});
  const inventory = wallet.inventory;
  useEffect(() => {
    if (!inventory) return;
    const controller = new AbortController();
    const queue = inventory.holdings.filter(h => data.livePrices || hasCryptoReplay(h.mint) || data.assets.some(a => a.mint === h.mint));
    async function worker() {
      while (!controller.signal.aborted) {
        const item = queue.shift();
        if (!item) return;
        const value = await screen(item.mint, controller.signal);
        if (!controller.signal.aborted) setResults(previous => ({ ...previous, [item.mint]: value }));
      }
    }
    // Start after mount cleanup so a discarded React render cannot spend API calls.
    queueMicrotask(() => { void Promise.all([worker(), worker()]); });
    return () => controller.abort();
  }, [inventory, data.livePrices, data.assets]);

  if (!inventory) return null;
  return <>
    {inventory.source === "saved" && <p className="text-sm text-muted">Using the saved directory from {inventory.fetchedAt.slice(0, 10)}. New listings may be missing.</p>}
    {inventory.holdings.length === 0 ? <p>No supported assets found in this wallet. Browse assets below or try a simulation.</p> :
      <ul>{inventory.holdings.map(h => <AssetRow key={h.mint} asset={h} holding={h} wallet={wallet} data={data} automatic={results[h.mint]} deposit={deposit} />)}</ul>}
  </>;
}

export function AssetBrowser({ wallet, data }: { wallet: WalletState; data: PortfolioView }) {
  const [directory, setDirectory] = useState<AssetDirectory>(() => withCryptoMajors({ ...saved, source: "saved" }));
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(10);
  const managed = useManaged(wallet.address);
  const [depositPool, setDepositPool] = useState<PortfolioCandidate | null>(null);
  const deposit: Deposit = wallet.address && data.livePrices ? setDepositPool : undefined;
  useEffect(() => {
    if (!data.livePrices) return;
    const controller = new AbortController();
    fetchJson<AssetDirectory>("/api/assets", { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setDirectory(value);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [reload, data.livePrices]);
  const search = query.trim().toLowerCase();
  const matches = directory.assets.filter(a => a.mint.includes(query.trim()) ||
    (a.mint === solUsd.tokenX.address && search === "wsol") ||
    (a.symbol + " " + a.name).toLowerCase().includes(search));
  return <>
    {depositPool && wallet.address && <DepositDialog pool={depositPool} wallet={wallet} managed={managed} onClose={() => setDepositPool(null)} />}
    <ManagedPanel managed={managed} />
    {wallet.address && <section>
      <div className="market-title"><h2>Your assets</h2><button className={buttonClass.link + " text-sm"} onClick={wallet.refresh}>Refresh balances</button></div>
      {wallet.inventory ? <Holdings key={wallet.address} wallet={wallet} data={data} deposit={deposit} /> :
        wallet.balanceError ? <p role="alert">{wallet.balanceError} <button className={buttonClass.link} onClick={wallet.refresh}>Retry</button></p> :
          <p role="status">Reading Solana token accounts…</p>}
    </section>}
    <section className="directory">
      <div className="market-title"><h2>Explore assets</h2>
        <label><Search size={16} aria-hidden /><input aria-label="Search assets" data-primary-filter="" type="search" placeholder="Name, ticker or mint"
          value={query} onChange={e => { setQuery(e.target.value); setLimit(10); }} /></label>
      </div>
      {failed && <p role="alert">Couldn’t refresh the directory. <button className={buttonClass.link} onClick={() => { setFailed(false); setReload(n => n + 1); }}>Retry</button></p>}
      <p className="directory-meta">{directory.source === "saved" ? "Saved" : "CoinGecko"} directory · {directory.fetchedAt.slice(0, 10)} · {matches.length} {search ? "matches" : "Solana assets"}</p>
      {!matches.length && <p>No matching assets. Try a ticker or Solana mint.</p>}
      <ul>{matches.slice(0, limit).map(asset => <AssetRow key={asset.mint} asset={asset} wallet={wallet} data={data} deposit={deposit} />)}</ul>
      {matches.length > limit && <button className={buttonClass.secondary + " mt-4"} onClick={() => setLimit(n => n + 20)}>Show more assets</button>}
    </section>
  </>;
}
