import Image from "next/image";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cryptoMajor, cryptoMajors, hasCryptoReplay } from "@/lib/crypto-majors";
import { deployableShare, type Mandate, type PortfolioView } from "@/lib/portfolio";
import { buttonClass } from "./ui";
import { shortAddress, type WalletState } from "./wallet";

const goals = [
  { id: "preserve", label: "Preserve exposure", description: "Keep at least 90% of the original tokens outside pools. No upfront swaps." },
  { id: "yield", label: "Maximize yield", description: "Use up to 100% for liquidity. Allow swaps within your limits." },
] as const;

export function units(amount: number) {
  return amount.toLocaleString("en-US", { maximumFractionDigits: 15 });
}

export function intervalText(ms: number) {
  if (ms % 3_600_000 === 0) return ms === 3_600_000 ? "hour" : `${ms / 3_600_000} hours`;
  if (ms % 60_000 === 0) return ms === 60_000 ? "minute" : `${ms / 60_000} minutes`;
  return `${ms / 1000} seconds`;
}

export function AssetIcon({ symbol, size }: { symbol: string; size: number }) {
  const png = ["WETH", "WBTC", "USDT", "JUP"].includes(symbol);
  if (!png && !["NVDAx", "TSLAx", "AMZNx", "CRCLx", "SOL", "cbBTC", "USDC"].includes(symbol)) {
    return <span className="asset-monogram" aria-hidden style={{ width: size, height: size }}>{symbol.slice(0, 3)}</span>;
  }
  return <Image alt="" unoptimized src={`/tokens/${symbol}.${png ? "png" : "webp"}`} width={size} height={size} className="rounded-full" />;
}

export function PortfolioSetup({ data, busy, children, onStart, wallet, selection, back }: {
  data: PortfolioView; busy: boolean; children: ReactNode; onStart: (mandate: Mandate) => void;
  wallet: WalletState; selection: NonNullable<WalletState["selection"]>; back: () => void;
}) {
  const { symbol } = selection;
  const [amount, setAmount] = useState("");
  const [stop, setStop] = useState("");
  const [review, setReview] = useState(false);
  const [goal, setGoal] = useState<Mandate["mandate"]>("preserve");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [review]);
  const asset = selection.holding ?? selection.product ?? data.assets.find(a => a.symbol === symbol);
  const watch = !!asset && !data.assets.some(a => a.mint === asset.mint);
  if (!asset) return <button className={buttonClass.link} onClick={back}>Asset unavailable. Return to Explore</button>;
  const owner = selection.wallet;
  const available = owner ? wallet.balances?.[asset.mint] : undefined;
  const display = wallet.inventory?.holdings.find(item => item.mint === asset.mint)?.displayAmount;
  const scale = "decimals" in asset ? 10 ** Number(asset.decimals) : 1;
  const original = Math.round(Number(amount) * scale);
  const maxPool = watch ? 0 : Math.floor(original * deployableShare(goal));
  const blocked = owner && (!data.livePrices ? "Wallet plans require live CoinGecko prices on this installation."
    : data.configuredOwner && owner !== data.configuredOwner ? "This installation only supports " + shortAddress(data.configuredOwner) + "."
    : selection.holding?.precisionLimited ? "Balance precision exceeds the supported limit."
    : wallet.balanceError || (available === 0 ? "Your wallet has no available " + symbol + "." : ""));
  const waiting = !!owner && available === undefined;
  const limits = [
    ["Quantity", units(Number(amount)) + " " + symbol],
    [watch ? "Backtest goal" : "Strategy", goals.find(g => g.id === goal)!.label],
    ...(watch ? [["Live allocation", "None"]] : [
      ["Maximum in pools", units(maxPool / scale) + " " + symbol],
      ["Minimum held outside pools", units((original - maxPool) / scale) + " " + symbol],
    ]),
    ["Stop loss", Number(stop) + "%"],
    ["Check interval", "Every " + intervalText(data.checkIntervalMs)],
  ];

  return <div className="plan-setup">
    <button type="button" disabled={busy} className="plan-back" onClick={() => review ? setReview(false) : back()}>
      <ArrowLeft size={16} />{review ? "Edit plan" : "Explore"}
    </button>
    <div className="plan-heading">
      <AssetIcon symbol={symbol} size={44} />
      <div>
        <h1 ref={heading} id="heading-portfolio" tabIndex={-1}>{review ? "Review plan" : watch ? "Research " + symbol : "Plan for " + symbol}</h1>
        <p>{owner ? "Phantom · " + shortAddress(owner) : "Simulation · No wallet required"}</p>
      </div>
      {!review && !owner && (!watch || cryptoMajor(asset.mint)) && <select aria-label="Change asset" value={asset.mint}
        onChange={e => {
          const major = cryptoMajor(e.target.value);
          if (major) wallet.research(major);
          else wallet.simulate(data.assets.find(a => a.mint === e.target.value)!.symbol);
          setAmount("");
        }}>
        <optgroup label="Tokenized stocks">
          {data.assets.map(a => <option key={a.mint} value={a.mint}>{a.symbol}</option>)}
        </optgroup>
        <optgroup label="Crypto">
          {cryptoMajors.filter(a => data.livePrices || hasCryptoReplay(a.mint)).map(a =>
            <option key={a.mint} value={a.mint}>{a.symbol} · {a.name}</option>)}
        </optgroup>
      </select>}
    </div>
    {blocked ? <div className="flex flex-col gap-4 text-sm">
      <p role="alert">{blocked}</p>
      {wallet.balanceError && <button className={buttonClass.secondary} onClick={wallet.refresh}>Retry balance check</button>}
      {!watch && <button className={buttonClass.primary} onClick={() => wallet.simulate(symbol)}>Simulate with {symbol}</button>}
    </div> :
    <form key={review ? "review" : "input"} onSubmit={e => {
      e.preventDefault();
      if (busy || waiting) return;
      if (!review) {
        setReview(true);
        return;
      }
      onStart({ mint: asset.mint, amount: Number(amount), mandate: goal, stopLossPct: Number(stop) });
    }}>
      <fieldset className="plan-fields" disabled={busy || waiting}>
        {owner && <p className="text-sm" role="status">{available === undefined ? "Checking balance…" : <>
          {display !== undefined && <span className="mb-1 block">Wallet display · {units(display)} {symbol}. Limits use unscaled token units.</span>}
          Available · {units(available)} {symbol} {!review && <button type="button" className={buttonClass.link} onClick={() => setAmount(String(available))}>Max</button>}
        </>}</p>}
        {review ? <>
          <dl className="limit-values">{limits.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
          {watch ? <>
            <p className="plan-note">{data.livePrices ? "Ranger collects up to 180 days of trading history for one Meteora pool." : "Ranger uses saved Meteora pool history."} It tests the selected design on the final 40% of history. No funds move.</p>
            <p className="plan-note">{data.aiConfigured ? "One AI run can use your configured provider and incur charges. It receives the pool and plan limits, without your wallet address." : "No model configured. Ranger compares fixed strategy designs."}</p>
          </> : <>
          <p className="plan-note">Checks run while Ranger is open. If the initial USD value falls by {Number(stop)}% or more, Ranger blocks new entries and proposes withdrawal. The tokens can still lose value.</p>
          <p className="plan-note">{owner ? "Ranger verifies your balance and proposes an allocation. You approve and execute any trades separately." :
            "This simulation uses " + (data.livePrices ? "live token prices" : "saved market data") + ". No funds move."}</p></>}
          {children}
        </> : <>
          <div className="plan-inputs">
            <label>Quantity
              <span>
                <input data-primary-filter="" type="number" required inputMode="decimal" value={amount}
                  min={"decimals" in asset ? 1 / scale : 1e-15} max={available ?? Number.MAX_SAFE_INTEGER / scale} step={"decimals" in asset ? 1 / scale : "any"}
                  onChange={e => setAmount(e.target.value)} placeholder="0.00" aria-label={'Quantity in ' + symbol} />
                {symbol}
              </span>
            </label>
            <label>Stop loss
              <span>
                <input type="number" inputMode="decimal" required aria-label="Stop loss percentage" aria-describedby="stop-explanation"
                  value={stop} min={0} max={100} step="any" placeholder="0.00" onChange={e => {
                    const value = e.target.valueAsNumber;
                    e.target.setCustomValidity(value <= 0 || value >= 100 ? "Choose a percentage above 0 and below 100." : "");
                    setStop(e.target.value);
                  }} />
                %
              </span>
            </label>
          </div>
          {watch ? <p id="stop-explanation" className="plan-note">Ranger tests this stop in replay and locks the plan if the monitored value drops by your limit. It won’t sell your tokens.</p> :
          <p id="stop-explanation" className="plan-note">If the plan’s USD value drops by this percentage, Ranger pauses new entries and proposes withdrawal. It won’t sell your tokens.</p>}
          <fieldset>
            <legend>{watch ? "Backtest goal" : "Strategy"}</legend>
            <div className="goal-picker">
              {goals.map(option => (
                <label key={option.id}>
                  <input type="radio" className="sr-only" name="strategy" value={option.id}
                    checked={goal === option.id} onChange={() => setGoal(option.id)} />
                  <span className="choice" aria-hidden>{goal === option.id && <Check size={12} strokeWidth={3} />}</span>
                  <span>{option.label}<small>{option.description}</small></span>
                </label>
              ))}
            </div>
          </fieldset>
        </>}
        <button type="submit" className={buttonClass.primary} disabled={review && available !== undefined && Number(amount) > available}>
          {busy ? (watch ? "Collecting history and testing…" : "Finding pools…") : !review ? <>Review plan <ArrowRight size={16} aria-hidden /></> : watch ? "Start research" : owner ? "Start plan" : "Start simulation"}
        </button>
      </fieldset>
    </form>}
  </div>;
}
