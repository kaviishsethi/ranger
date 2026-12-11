# Ranger: vision and path

Updated December 10, 2026. The product keeps its original name **Ranger** (briefly explored under the candidate name Stillwatch; the folder, brand config, and memo prefix all use `ranger`). Name, mark and colors are in [BRAND.md](BRAND.md). This file is the source of truth for what we are building
and why. Change it when a decision changes.

> **One line:** an agent that keeps your Meteora liquidity in range, including tokenized-stock pools that trade while
> Wall Street sleeps.

## 1. The goal

Win the **AI Agents** track of
[Long Tail: a CoinGecko API Hackathon on Solana](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data)
(Superteam Earn, $27.31k pool).

- **Judging lens:** *"Does it act reliably on its own, and are its answers grounded in data?"*
- **Judged on:** usefulness, CoinGecko data at work, execution (a judge runs it from the README), Solana integration, design and a 3-minute demo.
- **Track fit:** the track rule says that if the agent is the main thing you built, it enters AI Agents, even when it manages money.
- **Dates:** submit by **Dec 15, 23:59 UTC**. Winners on **Dec 22**.
- **Hard rules:**
  - CoinGecko data must be core and attributed wherever shown.
  - Never commit keys.
  - Fabricated results disqualify.
  - The submission needs a public repo, a demo video of 3 minutes or less, and a README with "How CoinGecko API is used" and "How Solana is used."

## 2. The problem

1. **Concentrated liquidity pays only while the price stays in your range.** On Meteora DLMM, a position that drifts out of range earns nothing and slowly turns into the losing side of the pair. Watching it all day is the job.
2. **Tokenized stocks make it harder.** Meteora now lets anyone pair tokens with 100+ xStocks (AMZNx, NFLXx and others), and Meteora launched DLMM Pro in November 2026. These pools trade 24/7, but the reference market (NYSE/Nasdaq) does not. Overnight and on weekends the onchain price drifts on thin liquidity, premiums to the real share can grow large, and at Monday's open the price jumps. LPs sitting in range across the open lose to traders who arbitrage the gap.

## 3. What we build

An autonomous agent that manages Meteora DLMM positions, for crypto pairs and tokenized-stock pairs.

- **Recenter and resize.** It sets the range from realized volatility and how much liquidity sits in the pool's bins, and moves it when the price drifts out.
- **Market-hours awareness for stock pools.** Before the reference market closes, it widens or steps out. It tracks the premium or discount to the reference price while the market is shut, and recenters on the real price at the open.
- **Exit on danger.** If large liquidity leaves the pool (CoinGecko liquidity events), the premium breaks a set limit, or the price sources disagree, it pulls the position.
- **Policy, set by the owner:** which pools, the most capital per pool, how often it may rebalance, and the most it may lose to swap costs per rebalance.
- **AI Strategist & Pool Discovery.** A provider-agnostic LLM strategist layer (`src/server/strategist.ts`, `src/server/strategist-llm.ts`) screens Meteora pools via CoinGecko + Meteora telemetry, inspects training-split regimes and mistakes audits, and nominates bounded per-pool policy overrides. Every proposal must pass chronological 60/40 walk-forward, 7-offset stability, drawdown, and depth-sensitivity verification (`src/replay/verifier.ts`) before an owner can apply it; rejected hypotheses and insufficient-sample pools are reported transparently alongside winners.
- **Receipts.** Every action records the exact data behind it (endpoint, timestamp, values) and a one-line reason. The dashboard is a timeline of those receipts.
- **Scorecard.** Fees earned against impermanent loss and swap costs, compared with simply holding and with a static range that is never touched, together with the verified AI Strategist dossier and pool screening rubric.

Keep the dashboard minimal: Positions, Receipts and Scorecard, nothing else. The visual direction uses the Belle Époque botanical lithograph palette extracted in `taste/mucha-nouveau/`: a botanical sage-linen mat (`#d8ddc5`), sunlit ivory ledger plates (`#faf4e6`), sepia ink (`#261b12`), burnished copper action (`#7a421a`), and antique gilt architectural framing (`#b58e54`). The mark ships as `public/logo.svg` for light contexts, `public/logo-dark.svg` for dark contexts, an adaptive `public/favicon.svg`, and inside a rosette medallion in the dashboard header. Palette and contrast are in [BRAND.md](BRAND.md#colors).

## 4. Proving it acts reliably

Replay the agent over real pool history from CoinGecko (pool OHLCV, trades and liquidity events, including dead pools), against two baselines: holding, and a static range.

- Report the numbers exactly as produced, losses included.
- For stock pools, report the weekend-gap results separately. Those pools only date back to mid-2025, so say how short the history is.
- Show the agent's own mistakes and false exits next to its wins.

## 5. How we use CoinGecko

- **Pool data and OHLCV** for volatility and range sizing.
- **Pool trades** and **liquidity events** (add and remove) for danger signals. Liquidity events exist for DLMM Pro
  pools only, not classic DLMM (see §9).
- **A token's top pools** to find and compare Meteora pools.
- **Tokenized-stock and RWA data** for the stock leg.
- **Coin Insights**, optionally, to explain sharp moves in a receipt.

The stock's reference price comes from outside CoinGecko (see §7 and §9). Endpoints, history depth and plan limits
were confirmed live on Dec 10, 2026: see §9.

## 6. How we use Solana

- **The Meteora DLMM SDK** to open, rebalance and close positions.
- **Jupiter** for any swap needed to rebalance the two sides.
- **A signer the owner can revoke**, limited to Meteora and Jupiter (Folio's Privy policy pattern is a reference), or a mode where it only proposes and the owner approves.
- **Receipts written onchain** (a memo or account) so anyone can check the agent's history.

## 7. Decisions on open items, and when to stop and ask

- **Tokenized-stock eligibility.** `allowTokenizedStocksLive` defaults to `true` for the hackathon demo. Owners can
  change it in the Policy drawer or with `PUT /api/policy`. Turning it off restricts stock pools to replay, simulation,
  and unsigned receipt memos. `LIVE_TRADING_ENABLED=false` is the separate default until the owner enables live
  signing and configures a Privy signer and policy. [xStocks product legal overview](https://docs.xstocks.fi/docs/product-legal-overview)
- **Reference price outside market hours (resolved).** While US equity markets are closed, the hard anchor is the
  official last NYSE/Nasdaq regular-session close (16:00 ET, or 13:00 ET on early-close days). Pre- and post-market
  prints, and Pyth Pro Blue Ocean overnight prices when `PYTH_API_KEY` is set, are recorded as secondary context only.

## 8. Deliberately left out

- **Pools outside Meteora** for the first version.
- **Leverage.**
- **Promised profits.**

## 9. Data and SDK contract checks (Dec 10, 2026)

Live API checks before building. Re-run them if a plan or SDK version changes.

**CoinGecko Pro** (`500 req/min`, `500,000` calls a month):

- `/onchain/networks/solana/pools/{addr}/ohlcv/{day|hour|minute}` works, paging with `before_timestamp` back to pool
  creation.
- `/trades` and `/trades/range` work back 365 days.
- `/liquidity_events` returns HTTP 200 with real add and remove events on `meteora-dlmm-pro` (and `meteora-damm-v2`).
  On classic `meteora` DLMM it returns HTTP 400: `"Liquidity events are not tracked for this network or DEX."` So the
  liquidity-exit signal works for DLMM Pro pools only.
- `pool_fee_percentage` is `null` for `meteora` pools on CoinGecko. Bin step and the dynamic fee settings are read from
  Meteora's `https://dlmm.datapi.meteora.ag/pools/{addr}` instead.
- `/rwas/*`, `/tokens/{mint}/pools` and `/insights` all return HTTP 200.

**Equity reference price:**

- Pyth Hermes `/v2/updates/price/latest` returns HTTP 401 without a Pyth Pro API key, and the
  `benchmarks.pyth.network` TradingView history returns 404.
- Yahoo Finance v8 chart (`interval=1h`, `includePrePost=true`) returns a full year of regular and extended-hours US
  equity bars. It is the default source. It is an unofficial endpoint with no SLA, so every receipt names it as the
  source.
- Pyth Hermes stays an optional adapter, used when `PYTH_API_KEY` is supplied.

**Meteora SDKs and Jupiter:**

- `@meteora-ag/dlmm` v1.9.14, program `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`.
- `@meteora-ag/dlmm-pro-sdk` v0.1.4, program `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n`.
- Jupiter `lite-api.jup.ag/swap/v1/quote` returns HTTP 200.
