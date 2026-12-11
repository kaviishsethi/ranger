import { AssetBrowser } from "./asset-browser";
import { ArrowRight, Wallet } from "lucide-react";
import type { StockHistory } from "@/server/stock-history";
import type { PortfolioView } from "@/lib/portfolio";
import { AssetIcon, units } from "./portfolio-setup";
import type { WalletState } from "./wallet";
import { buttonClass } from "./ui";

const names: Record<string, string> = { NVDAx: "NVIDIA", TSLAx: "Tesla", AMZNx: "Amazon", CRCLx: "Circle" };

function Trend({ prices }: { prices: number[] }) {
  const min = Math.min(...prices);
  const spread = Math.max(...prices) - min;
  const points = prices.map((p, i) => [142 * i / (prices.length - 1) + 1,
    spread ? 34 - (p - min) * 30 / spread : 19].join(",")).join(" ");
  return <svg className="stock-trend" viewBox="0 0 144 38" aria-hidden>
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
  </svg>;
}

export function Explore({ stocks, wallet, data, resume }: {
  stocks: StockHistory[]; wallet: WalletState; data: PortfolioView; resume: () => void;
}) {
  const plan = data.portfolio;
  const date = stocks[0]?.date;
  const asOf = date && stocks.every(s => s.date === date) && new Date(date).toLocaleDateString("en-US",
    { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return <section className="explore">
    <div className="market-banner">
      <h1 id="heading-portfolio" tabIndex={-1}>Find pools for your assets</h1>
      <p>{wallet.address ? "Ranger checks your holdings for Meteora pools. Select an asset to review risks and set limits." : "Connect Phantom to find Meteora pools for crypto, tokenized stocks, funds and commodities on Solana."}</p>
      <div className="market-actions">
        {plan ? <button className={buttonClass.secondary} onClick={resume}>View {plan.symbol} plan <ArrowRight size={16}/></button> : <>
          {!wallet.address && <button className={buttonClass.primary} onClick={wallet.open}><Wallet size={17}/>Connect wallet</button>}
          <button className={buttonClass.secondary} onClick={() => wallet.simulate(stocks[0].symbol)}>Try a simulation <ArrowRight size={16}/></button>
        </>}
      </div>
    </div>
    {plan && <p className="mt-4 text-sm">End your current {plan.symbol} plan before starting another.</p>}
    <AssetBrowser wallet={wallet} data={data} />
    <details className="historical-stocks">
    <summary>Stock replay benchmarks</summary>
    <div className="market-title">
      <h2>Historical prices</h2>
      <p>{asOf ? "US market close · " + asOf : "Historical US market closes"}</p>
    </div>
    <div className="stock-row stock-head" aria-hidden>
      <span>Stock</span><span>Share price</span><span>1 day</span><span>{wallet.address ? "Wallet balance" : "30 sessions"}</span><span />
    </div>
    {stocks.map(({ symbol, prices }) => {
      const price = prices.at(-1);
      const prior = prices.at(-2);
      const change = price && prior ? (price / prior - 1) * 100 : null;
      const balance = wallet.balances?.[data.assets.find(a => a.symbol === symbol)?.mint ?? ""];
      const color = change === null ? "text-muted" : change < 0 ? "text-coral" : "text-green";
      const row = <>
        <span className="stock-name"><AssetIcon symbol={symbol} size={40} />
          <span><strong>{names[symbol]}</strong><small>{symbol}</small></span>
        </span>
        <span className="stock-price">{price ? "$" + price.toFixed(2) : "—"}</span>
        <span className={"stock-change " + color}>{change === null ? "—" : (change > 0 ? "+" : "") + change.toFixed(2) + "%"}</span>
        <span className="stock-data">{wallet.address
          ? <span className="stock-balance">{balance !== undefined ? units(balance) + " " + symbol : wallet.balanceError ? "Unavailable" : "Loading…"}</span>
          : prices.length > 1 && <span className={color}><Trend prices={prices} /></span>}</span>
      </>;
      return plan ? <div key={symbol} className="stock-row">{row}</div> :
        <button key={symbol} type="button" className="stock-row" onClick={() => wallet.plan(symbol)}>
          {row}<span className="stock-action"><span>Plan</span><ArrowRight size={16} aria-hidden /></span>
        </button>;
    })}
    <p className="market-credit">Underlying stock prices from Yahoo Finance. Token prices can differ.</p>
    </details>
  </section>;
}
