<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg">
  <img src="public/logo.svg" width="64" height="64" alt="Ranger logo">
</picture>

# Ranger

**An AI agent that runs Meteora liquidity on Solana, grounded in CoinGecko data, and disciplined enough to step aside when the evidence isn't there.**

Built for the AI Agents track of [Long Tail: a CoinGecko API Hackathon on Solana](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data).

[![Watch the 2:57 video](docs/video-poster.jpg)](https://github.com/kaviishsethi/ranger/releases/tag/video)

▶ **[Watch the video (2:57)](https://github.com/kaviishsethi/ranger/releases/tag/video)**

🌐 **Live app: [ranger-production-52ee12f1.up.railway.app](https://ranger-production-52ee12f1.up.railway.app)** on live CoinGecko data. Anyone can browse every tab and deposit from Phantom; starting asset plans, tracked-pool checks and policy changes need the owner token.

| Pools | Activity: every decision with its evidence | Backtests |
| --- | --- | --- |
| [![Pools: live Meteora pools with price, fee APR, TVL, the agent's range and signal](docs/screenshots/pools.jpg)](docs/screenshots/pools.jpg) | [![Activity: a proposal with the CoinGecko, Meteora and Jupiter data behind it](docs/screenshots/activity.jpg)](docs/screenshots/activity.jpg) | [![Backtests: Ranger against a 50/50 hold and a static range](docs/screenshots/backtests.jpg)](docs/screenshots/backtests.jpg) |

## The problem

Concentrated liquidity earns only while the price stays inside your range. On Meteora DLMM, a position that drifts out of range earns nothing and slowly turns into the losing side of the pair.

Tokenized stocks make this harder. NVDAx, TSLAx and other xStocks trade around the clock on Solana, but NYSE and Nasdaq close. Overnight and over weekends the onchain price drifts on thin liquidity, and at the next open it jumps. LPs still in range pay for that gap. Across 250 weekend windows in Ranger's replay data, the mean absolute Monday gap was 1.88% and the largest weekend spread reached 34.13% ([weekend-gap results](#tokenized-stock-weekend-gaps)).

## What Ranger does

- **Discovers pools.** For any Solana holding or tokenized product, Ranger finds Meteora pools through CoinGecko's onchain API and screens them for liquidity, fees, exit capacity and risk flags.
- **Sizes ranges** from realized volatility and recenters when the price drifts out.
- **Steps aside** before the stock market closes, when liquidity leaves a pool, or when price sources disagree.
- **Stays inside the owner's policy:** allowed pools, capital per pool, rebalance frequency, swap-cost cap and a stop loss.
- **Explains every decision.** Each action records the endpoint, timestamp and values behind it, plus a one-line reason.
- **Researches new strategies with an LLM.** The AI strategist proposes rules from training data. Every idea must then survive walk-forward testing on the held-out 40% of history before the owner can apply it.

- **Takes deposits and keeps them in range.** Connect Phantom, choose a pool and an amount, and Ranger swaps to the right mix, opens a volatility-sized range, then re-checks every five minutes. Either Ranger rebalances it around the clock from an agent wallet, or each move waits for your approval in Phantom. See [Deposit and let Ranger manage it](#deposit-and-let-ranger-manage-it).

**What the agent cannot do.** The model cannot sign, trade, submit code or loosen the owner's limits. Ranger prepares *unsigned* Meteora, Jupiter and SPL Memo transactions, and the owner's wallet approves them. The one exception is a deposit you hand to an agent wallet: there Ranger's rule engine (never the model) signs the moves, inside the same policy limits, and a withdrawal can only pay out to your address.

## Run it

Use Node **22.18 or later**. Everything below runs offline from the committed, hash-pinned [v1 snapshot](data/snapshots/v1/manifest.json). No API keys are needed.

```sh
npm install
npm run data:validate && npm run replay:run && npm run strategist:verify && npm test
```

This checks the snapshot's SHA-256 hashes, reruns the deterministic 11-pool replay (it reproduces [`results.json`](data/replay/v1/results.json) byte for byte), verifies the [AI strategist dossier](data/strategist/v1/dossier.json), and runs the test suite.

Then start the dashboard and open [localhost:3000](http://localhost:3000):

```sh
npm run dev            # or: npm run build && npm start
```

| Tab | What it shows |
| --- | --- |
| **Pools** | Where the app opens. The 11 tracked pools with live 24h fee APR (Meteora's last-24h fees ÷ TVL, annualized), TVL, and the agent's own range and signal. Crypto pools have a **Deposit** button; your deposits are listed above the table. |
| **Explore** | Search CoinGecko's directory of Solana assets (or connect Phantom to see your holdings), see the Meteora pools for each, and start a plan with a quantity, goal and stop loss. **Try a simulation** runs a plan without a wallet. |
| **Activity** | Every past decision with its reason and source data. |
| **Backtests** | Ranger vs Hold vs a static range on real history, led by the three pools you can deposit into, with the all-pool total beside it. Also the AI strategist's trials, including the rejected ones. |

**Live data (optional).** Copy the example env file and set `COINGECKO_API_KEY` in `.env.local` ([`.env.example`](.env.example) lists every variable):

```sh
cp -n .env.example .env.local
npm run agent:run                      # read-only check of all 11 pools
npm run agent:run -- --mode=propose    # also prepare unsigned transactions
npm run strategist:run -- --mode=live  # live LLM research
```

`--mode=propose` needs `SOLANA_OWNER_PUBKEY`. Live research needs `OPENCODE_GO_API_KEY`, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`. `npm run strategist:run -- --mode=offline` runs the strategist without a model.

**Hosting.** The live app is a single Railway service that builds and starts with `npm run build` and `npm start` on every push to `main`. Railway holds no database, only a volume mounted at `data/runtime`, where deposits, agent wallets and receipts are stored. Keep it to one replica: the 24/7 agent loop runs inside the server process. Production sets these variables:
- `COINGECKO_API_KEY` and `HELIUS_API_KEY` for live data.
- `AGENT_MASTER_SEED` for agent wallets. Generate it with `openssl rand -base64 32`, back it up, and never reuse it elsewhere.
- `STRATEGIST_OWNER_TOKEN` to protect owner actions.
- `OPENCODE_GO_API_KEY` for the AI strategist.

Railway waits for `GET /api/health` before switching a deploy live. Each client is limited to 120 API requests a minute ([`src/proxy.ts`](src/proxy.ts)), pages refuse to be framed, and server errors are logged with RPC keys redacted. The server re-checks the 11 tracked pools every hour, matching CoinGecko's hourly bars, and records a proposal in Activity only when a pool's action changes. **Check 11 pools** runs one on demand. Fee APRs refresh every five minutes.

## Deposit and let Ranger manage it

1. Open a pool in **Pools**, or an asset such as Solana in **Explore**, and choose **Deposit**. Phantom connects first if it isn't already. Ranger takes deposits into classic Meteora DLMM pools that pair two crypto majors (SOL, cbBTC, WBTC, WETH, USDC, USDT, JUP). Stock pools and DLMM Pro pools stay research only for now.
2. Choose who signs the moves. **Ranger handles it** (the default when the server has `AGENT_MASTER_SEED`) sends your deposit to an agent wallet that Ranger rebalances around the clock, even with the page closed. **I approve each move** keeps funds in your wallet. Then choose the token and amount and **Review deposit**. The agent reads live CoinGecko and Meteora data and either proposes a range or explains why it is holding. The preview shows the deposit's value, the price range it earns fees in, the position rent and the number of transactions, with the agent's full reasoning one click away. Rent is refundable when the position closes, and a SOL deposit shrinks to leave room for it.
3. **Approve in Phantom.** With an agent wallet this is a single transfer of your tokens, the position rent and 0.03 SOL for fees; the server checks that it pays only that agent wallet before relaying it, and the agent opens the range within a minute. Otherwise Ranger builds the sequence fresh and asks Phantom to sign it once: a Jupiter swap to the right mix, the Meteora position (new position accounts are generated in your browser and discarded after signing), and an SPL Memo receipt. Ranger sends them in order and stops at the first failure.
4. **Your deposits** lists each position with its value, range and status. An agent wallet shows its recent moves with Solscan links; Ranger checks it every five minutes on the server. **Withdraw** asks you to sign a short message in Phantom, then Ranger closes the position and returns every token and all SOL to your wallet. For a deposit you approve move by move, the agent re-checks every five minutes while the page is open. When the price leaves the range or a danger signal fires, it proposes a recenter or exit with its reason, under the owner policy's cooldown and swap-cost limits. Nothing moves until you approve. **Withdraw** returns all liquidity, fees and rent to your wallet.

**Custody.** In approve-each-move mode Ranger never holds a key: the server only builds unsigned transactions and relays the ones your wallet signed. In agent-wallet mode the server holds the key to a wallet made for your address and that pool alone. Each key is derived from `AGENT_MASTER_SEED` (HMAC-SHA256 of the owner and pool), so nothing secret is written to disk and the seed alone recovers every agent wallet: back it up, and never reuse a production seed locally. There is no deposit cap. Liquidity can be worth less than simply holding. [Agent wallets](src/server/agent-wallet.ts) [Managed deposits](src/server/managed.ts) · [Panel and dialog](src/components/managed.tsx)

## How CoinGecko API is used

CoinGecko is the agent's source of market truth. The [CoinGecko Pro client](src/server/coingecko.ts) calls `https://pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header.

| Endpoint | Role |
| --- | --- |
| `/coins/markets?category=tokenized-products` and `/coins/list?include_platform=true` | Build the asset directory: match tokenized products to Solana mints by coin ID, paging up to 20 batches of 250. |
| `/simple/token_price/solana` | Price the stock and wallet quote assets by mint. Quotes must be under five minutes old. |
| `/onchain/networks/solana/tokens/{mint}/pools` | Discover, screen and rank Meteora pools for a token. |
| `/onchain/networks/solana/pools/{addr}` | Check pool, token and DEX identity and read market metadata. |
| `/onchain/networks/solana/pools/{addr}/ohlcv/hour` | Hourly USD candles (`currency=usd`) and pair-price candles (`currency=token&token=base`) for valuation, volatility and range sizing. |
| `/onchain/networks/solana/pools/{addr}/trades` | Recent trades for volume and buy/sell pressure. |
| `/onchain/networks/solana/pools/{addr}/trades/range` | Trades from historical windows for the replay. |
| `/onchain/networks/solana/pools/{addr}/liquidity_events` | Detect liquidity outflows (a danger exit) and reconstruct historical DLMM Pro TVL from add/remove events. |
| `/rwas/{id}` | Match a stock ticker to its Solana mint. |
| `/insights` | Attach matching notes to receipts as optional context for market moves. |

**Contract checks.** The snapshot records each endpoint's live response ([validation report](data/snapshots/v1/validation-report.json)). `/liquidity_events` returns real add/remove events for `meteora-dlmm-pro` (97 events for Pro #1 and 13 for Pro #2). For classic `meteora` DLMM it returns HTTP 400, `"Liquidity events are not tracked for this network or DEX."`, so Ranger records `liquidityEventsSupported: false` and skips that signal for those pools. Classic `pool_fee_percentage` is `null`, so bin steps and fee tiers come from Meteora's `https://dlmm.datapi.meteora.ag/pools/{addr}` (classic) and Solana account state (DLMM Pro).

**Stock reference price.** While US markets are closed, spreads are anchored to the last completed regular-session close from Yahoo Finance's unofficial v8 chart endpoint (`https://query1.finance.yahoo.com/v8/finance/chart/{symbol}`, `interval=1h&range=1y&includePrePost=true`). Every receipt names it as the source. An optional Pyth Pro adapter accepts `PYTH_API_KEY` for overnight context. [Equity reference client](src/server/equity-ref.ts)

Market data provided by the [CoinGecko API](https://www.coingecko.com/en/api).

## How Solana is used

| Integration | Role |
| --- | --- |
| Meteora DLMM, `@meteora-ag/dlmm` v1.9.14 | Build liquidity opens, withdrawals and rebalances for `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`. |
| Meteora DLMM Pro, `@meteora-ag/dlmm-pro-sdk` v0.1.4 | Read tick and fee settings from Solana and build LP transactions for `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n`. |
| Jupiter Swap API v1 | Quote and build inventory swaps through `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`. The proposal builder enforces the owner's `maxSwapCostBps` cap. |
| SPL Memo | Write an onchain receipt with a compact `ranger\|v1\|...` payload to `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`. `POST /api/memo/verify` checks a transaction signature for the exact memo via Solana RPC. |
| Phantom + Solana RPC | Read the connected wallet's SPL Token and Token-2022 balances. Connecting shares only the public address and grants no signing rights. |
| Privy (optional) | [`scripts/privy-setup.ts`](scripts/privy-setup.ts) creates a revocable signer and an allowlist policy limited to Meteora, Jupiter, Memo and required helper instructions. |

- **`propose`** (default) checks mainnet pools and prepares unsigned Meteora, Jupiter and SPL Memo transactions for the owner to approve.
- **`live`** requires eligible pools, `LIVE_TRADING_ENABLED=true` and a configured Privy signer and policy. Privy signs under the allowlist policy. **The runner never broadcasts transactions automatically.** [Agent runner](src/server/agent-runner.ts)

## The AI strategist and walk-forward verification

In **Backtests**, choose **Let AI choose a stock** and run the strategist. A live model (OpenCode Go `deepseek-v4.1-flash` by default; Anthropic and OpenAI-compatible APIs also work) gets five read-only tools: `inspect_pool_regime`, `inspect_mistakes_audit`, `screen_candidate_pools`, `simulate_strategy_proposal` and `read_coingecko_insights`. It sees only the training window, has seven research calls (up to three simulations), and must nominate one exact trial or abstain.

It composes [strategy rules](src/engine/strategy.ts) from four decisions:

| Decision | Choices |
| --- | --- |
| Stock session | Withdraw to idle tokens before the close, or hold into post-market trading while both the regular close and a fresh post-market price agree with the pool within the owner's spread cap. |
| Entry and re-entry | Enter when eligible, or wait for three consecutive traded hourly closes with two increases. |
| Range placement | Center the range, follow or fade the 24-hour move, or shift toward the stock price in quote units. |
| Recenter | React to a breakout beyond a 0.5% buffer, wait for two closes beyond the same edge, or keep the range. Safety exits and session rules take priority. |

The nominee then faces the [verifier](src/replay/verifier.ts), which shares its engine with live checks:

- A chronological **60% train / 40% held-out test** split with identical starting endowments.
- **7 test start offsets** (0–144h). The edge must be positive on at least five of seven, with at least two distinct outcomes and at most one synthetic start.
- A **single-day jackknife**: the edge must survive removing the single best day and exceed offset noise.
- A **$100 per-pool max drawdown** tolerance, dead-pool protection, and **0.25× / 4× depth stress** tests.
- Pools with fewer than **720 observed candles** on either side are marked `insufficient_sample`: they can veto on safety failures but never approve.

The [policy validator](src/engine/policy.ts) rejects unknown rules and any loosening of owner limits. Only the owner can apply an approved proposal, after deterministic re-verification. Runs are labeled `live_llm`, `committed_dossier` or `deterministic_fallback` so provenance is always visible.

## Results

All numbers below are produced by the commands in [Run it](#run-it). Losses are reported as they came out.

### Replay: Ranger vs Hold vs a static range

Each strategy starts with **$10,000 per pool**, split **50/50** by value. Hold keeps the starting tokens. Static Range opens a fixed ±10% range snapped to Meteora bins. Fees, impermanent loss (IL), swap costs and action counts are for Ranger. The 11 pools deliberately include the dead CRCLx / SOL and MELANIA / TRUMP pools and both short-lived DLMM Pro pools. [Full results](data/replay/v1/results.json)

| Pool | UTC dates · candles | Ranger P&L | Hold P&L | Static Range P&L | Fees | Fee APR | IL | Swap costs | Rebalances | Danger exits | False exits | In range |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SOL / USDC | 2026-06-13 to 2026-12-10 · 4,319 | +$1,775.84 (+17.76%) | −$668.95 (−6.69%) | +$244.91 (+2.45%) | $5,502.23 | 120.7% | −$3,752.65 | $11.05 | 9 | 0 | 0 | 99.56% |
| SOL / USDC (10bp) | 2026-06-13 to 2026-12-10 · 4,319 | +$449.90 (+4.5%) | −$668.09 (−6.68%) | +$101.42 (+1.01%) | $3,692.71 | 75.09% | −$3,234.59 | $50.92 | 9 | 0 | 0 | 99.47% |
| cbBTC / SOL | 2026-06-13 to 2026-12-10 · 4,318 | −$2,205.16 (−22.05%) | −$1,974.04 (−19.74%) | −$2,136.05 (−21.36%) | $940.52 | 17.22% | −$1,702.74 | $165.16 | 5 | 0 | 0 | 99.49% |
| NVDAx / USDC | 2026-02-18 to 2026-12-10 · 1,265 | −$1,703.35 (−17.03%) | −$1,630.34 (−16.3%) | −$3,055.14 (−30.55%) | $165.97 | 25.07% | −$603.63 | $138.89 | 13 | 19 | 10 | 8.84% |
| NVDAx / SOL | 2025-12-10 to 2026-12-10 · 8,032 | −$5,199.68 (−52%) | −$4,397.66 (−43.98%) | −$5,610.07 (−56.1%) | $1,228.20 | 37.27% | −$2,145.44 | $589.99 | 95 | 44 | 46 | 48.84% |
| TSLAx / SOL | 2025-12-10 to 2026-12-10 · 8,152 | −$4,643.82 (−46.44%) | −$4,023.42 (−40.23%) | −$3,925.42 (−39.25%) | $899.36 | 60.1% | −$2,237.71 | $381.41 | 22 | 16 | 15 | 19.96% |
| AMZNx / SOL | 2025-12-10 to 2026-12-10 · 4,362 | −$796.84 (−7.97%) | −$2,426.12 (−24.26%) | −$5,602.02 (−56.02%) | $1.27 | 0.98% | −$27.64 | $161.67 | 1 | 1 | 2 | 1.36% |
| CRCLx / SOL | 2025-12-10 to 2026-12-10 · 4,840 | −$628.63 (−6.29%) | −$5,243.48 (−52.43%) | −$5,592.13 (−55.92%) | $0.02 | 0.37% | −$6.76 | $448.64 | 0 | 2 | 1 | 0.07% |
| MELANIA / TRUMP | 2026-06-02 to 2026-12-10 · 1,062 | −$1,371.88 (−13.72%) | −$5,990.92 (−59.91%) | −$6,238.31 (−62.38%) | $0.00 | 0.01% | −$15.77 | $615.03 | 0 | 1 | 1 | 0.5% |
| SOL / USDC (DLMM Pro #1) | 2026-12-05 to 2026-12-10 · 132 | +$240.95 (+2.41%) | +$367.27 (+3.67%) | +$394.71 (+3.95%) | $179.24 | 125.97% | −$26.94 | $2.12 | 0 | 1 | 0 | 89.86% |
| SOL / USDC (DLMM Pro #2) | 2026-12-07 to 2026-12-10 · 64 | −$23.33 (−0.23%) | −$49.08 (−0.49%) | −$23.33 (−0.23%) | $25.85 | 32.22% | −$2.47 | $0.03 | 0 | 0 | 0 | 98.59% |

### Tokenized-stock weekend gaps

Each window starts two hours before the Friday or pre-holiday regular close and ends 30 minutes after the next regular open. The active subset requires a Ranger position at the start of the window. Gap loss avoided is the P&L difference excluding fees. Fees forgone is Static Range fees minus Ranger fees.

| Scope | Windows | Ranger P&L | Static Range P&L | Hold P&L | Gap loss avoided | Fees forgone | Net vs Static Range | Beat / trailed | Mean absolute Monday gap | Max absolute weekend spread |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Active Friday-close windows | 60 | −$2,215.67 | −$2,469.63 | −$2,232.27 | +$654.10 | $400.22 | +$253.96 | 27 / 33 | 1.465% | 6.54% |
| All windows | 250 | −$1,356.01 | −$705.56 | +$1,897.37 | −$162.22 | $488.32 | −$650.45 | 106 / 111 | 1.883% (1.88% at two decimals) | 34.13% |
| NVDAx / USDC | 42 | +$936.97 | +$621.06 | −$465.11 | +$316.24 | $0.35 | +$315.91 | 5 / 4 | 2.142% | 33.86% |
| NVDAx / SOL | 52 | −$327.04 | −$682.61 | −$233.98 | +$347.15 | −$8.34 | +$355.57 | 25 / 27 | 1.962% | 34.13% |
| TSLAx / SOL | 52 | −$1,833.20 | −$38.32 | −$446.59 | −$1,303.90 | $490.97 | −$1,794.88 | 23 / 29 | 1.481% | 11.86% |
| AMZNx / SOL | 52 | −$132.74 | −$732.76 | +$1,364.96 | +$602.79 | $2.76 | +$600.02 | 26 / 26 | 1.075% | 22.13% |
| CRCLx / SOL | 52 | $0.00 | +$127.07 | +$1,678.09 | −$124.50 | $2.58 | −$127.07 | 27 / 25 | 2.805% | 30.75% |

**Short history.** NVDAx / SOL, TSLAx / SOL and AMZNx / SOL launched July 9, 2025, and CRCLx / SOL launched July 17, 2025. The snapshot has hourly candles for those pools from December 10, 2025. NVDAx / USDC launched February 18, 2026, and its candles start that day. All five series end December 10, 2026. Treat this as a small descriptive sample.

### AI strategist: offline verification

The [offline dossier](data/strategist/v1/dossier.json) compares 12 fixed hypotheses with the default policy across five stock pools. Of **60 scorecards**, **28 were rejected**, **32 had insufficient evidence** and **none passed**. All 12 portfolio tests failed at least one check. Several ideas won in training and lost on held-out data, which is exactly what the verifier exists to catch.

| Stock portfolio hypothesis | Train Δ (60%) | Test OOS Δ (40%) | Full period Δ | Failed checks |
| --- | ---: | ---: | ---: | --- |
| Regular hours only | +$1,502.28 | −$434.87 | +$730.74 | OOS edge, drawdown, depth |
| Regular hours with a stock reference range and confirmed breakouts | +$1,347.26 | −$255.63 | +$801.47 | OOS edge, drawdown, depth |
| Confirmed after-hours with the same range and breakout rules | +$924.77 | +$95.36 | +$843.61 | drawdown, depth |
| Trend with confirmation | −$1,433.09 | −$2,130.12 | −$2,218.69 | OOS edge, train consistency, drawdown, depth |
| Recovery and reversal | −$642.30 | +$84.09 | −$127.67 | train consistency, drawdown, depth |
| Keep the original range | −$5.96 | −$415.74 | −$262.54 | OOS edge, train consistency, depth |
| Exit-cost-aware drought handling | +$1,635.08 | −$148.41 | +$983.63 | OOS edge, drawdown, depth |
| Drought handling with an exit-capacity check | +$1,619.77 | +$529.76 | +$948.92 | drawdown, depth |
| 3σ volatility ranges | +$405.05 | −$215.46 | +$22.21 | OOS edge, drawdown |
| 48h rebalance cooldown | +$220.01 | −$442.98 | +$19.00 | OOS edge, drawdown |
| 1.5% closed spread limit | +$251.50 | −$8.26 | +$135.47 | OOS edge |
| 96h volatility lookback | +$140.82 | −$84.97 | +$45.84 | OOS edge |

### Mistakes and false exits

The audit compares each danger exit, weekend park and recenter with keeping the prior position and accruing fees for 24 hours (or until 30 minutes after Monday's open for a weekend park).

| Audit outcome | Count | Net benefit |
| --- | ---: | ---: |
| Helpful exits | 33 | +$1,235.64 |
| Gaps avoided | 31 | +$800.71 |
| Helpful recenters | 22 | +$1,223.16 |
| False exits | 75 | −$3,780.76 |
| Churn losses | 31 | −$2,292.70 |

- **Worst audited action.** A MELANIA / TRUMP danger exit cost −$698.52 relative to holding the prior LP position.
- **Largest audited benefit.** A TSLAx / SOL danger exit added +$366.88. The validation report flags the triggering March 3, 2026, 10:00 UTC candle as a price dislocation at **−52.20%** versus the last regular close.

### Pool screening (trailing 30 days, base fee only)

`GET /api/pools/discover` ranks Meteora pools by trailing 30-day base fees against concentrated ±10% quadratic LVR, modeled exit capacity at 100 bps, real-candle coverage (≥75% to recommend), pool age, liquidity-event support and risk flags.

| Tier | Tracked pools |
| --- | --- |
| **Recommended** | NVDAx / SOL (91, Fee/LVR 1.28×), cbBTC / SOL (88, Fee/LVR 1.14×) |
| **Watchlist** | SOL / USDC (75, Fee/LVR 0.49×), SOL / USDC 10bp (74), TSLAx / SOL (72, high exit cost), NVDAx / USDC (71), SOL / USDC DLMM Pro #2 (60, short history / thin TVL) |
| **Avoid** | SOL / USDC DLMM Pro #1 (57, liquidity outflow / short history), AMZNx / SOL (39, chronic drought / stale prints), MELANIA / TRUMP (0, dead pool), CRCLx / SOL (0, dead pool) |

### Methodology caveats

- **TVL and fees.** Classic DLMM applies snapshot-time Meteora TVL to the whole history. DLMM Pro reconstructs TVL backward from CoinGecko liquidity events. Replay spreads liquidity uniformly across the chosen range and uses LP base fees net of the protocol share, excluding dynamic fees.
- **Prices and execution.** Decisions use completed hourly candles and evidence available at the candle close. Missing trade hours carry the prior close with zero volume. Swaps use modeled fees and slippage. Terminal equity is marked to market before exit costs.
- **Snapshot evidence.** CoinGecko RWA prices are a single capture after the last candle, so historical equity spreads use Yahoo Finance bars. The 20 CoinGecko Insights notes were all posted December 10, 2026, and matched 0 replay receipts.
- **Retrospective.** These are comparisons on past data, repeated runs reuse the same history, and nothing here promises returns.

## How plans work

<details>
<summary><b>Wallet discovery and crypto on Solana</b></summary>

The [asset directory](src/server/asset-directory.ts) joins CoinGecko's tokenized products to Solana mints by coin ID and adds a pinned crypto list (SOL, cbBTC, WBTC, WETH, USDC, USDT and JUP, with [pinned mints](src/lib/crypto-majors.ts)). With a Pro key it refreshes after an hour. Offline, or if a refresh fails, it uses the [dated directory](data/assets/solana.json). `npm run assets:refresh` rewrites that file.

Ranger scans initialized SPL Token and Token-2022 accounts, ignores frozen, empty and unlisted balances, and aggregates by mint. SOL combines native lamports with wrapped SOL for research. No wrapping or transfer occurs. The wallet address goes only to the Solana RPC. Pool discovery sends public mints to CoinGecko. Screening uses deterministic rules and makes no paid model calls.

Crypto plans use the same quantity, goal and stop controls without stock-session rules. If the top two pages of USDC results have no Meteora pools, Ranger checks the known SOL/USDC pool directly and verifies its mints. Without a CoinGecko key, SOL and cbBTC simulations use the committed snapshot.
</details>

<details>
<summary><b>Researching a newly discovered asset</b></summary>

In **Explore**, search for a product such as AAPLx or pick one from your Phantom holdings. Choose **Research strategy**, enter a quantity, goal and stop loss, then **Review plan → Start research**. New assets need Solana RPC access and a live CoinGecko key.

1. Ranger ranks discovered Meteora pools and selects one, preferring venues with fee and liquidity data. A missing venue keeps the monitor open for later discovery.
2. The [collector](src/server/research-history.ts) checks token mints and pool settings, then fetches up to 180 days of completed hourly candles. It uses a US equity reference only when the CoinGecko product ID and Solana mint match the underlying stock or ETF.
3. With a configured provider, starting research authorizes one model run. The model receives public pool details, limits and training evidence, never the wallet address. It can test up to three designs, nominate one or abstain. Without a model, Ranger labels the comparison and uses three fixed designs.
4. **View replay evidence** shows the trials and the selected design against Hold, a static range and the default policy, on a chronological 60/40 split with at least 720 traded hours per side. `npm run portfolio:verify` reproduces the active study locally.

**Limits.** The venue comes from today's listings, and current fees and liquidity stand in for historical conditions. A passing result for a newly discovered asset never authorizes allocation, signing or broadcast. A stop locks monitoring without selling tokens.
</details>

<details>
<summary><b>Managing one stock across pools</b></summary>

| Mandate | Proposed allocation |
| --- | --- |
| Preserve exposure | Keep at least 90% of the original tokens outside LP. Use base-only bins above the current price for up to 10%. No upfront swaps. Trading through the range can still convert tokens to quote assets. |
| Maximize yield | Allocate up to the whole quantity within owner, liquidity and swap-cost limits. A swap into the pool's quote token may be proposed. Yield is not guaranteed. |

1. **Connect or simulate.** **Connect wallet** asks Phantom for the public address. Ranger reads available xStocks over Solana RPC. A wallet plan needs live CoinGecko prices, and a configured proposal owner must match the connected address. Connecting grants no signing rights. A simulation ignores wallet balances.
2. **Discover and verify.** Each check scans up to two pages of CoinGecko's top pools for the mint, screening up to five Meteora candidates per page. Only allowlisted venues with a validated snapshot and an approved plan-specific strategy can receive a proposal. CRCLx's tracked venue is depleted, and a new listing alone does not make it eligible.
3. **Compare.** For NVDAx, TSLAx, AMZNx and CRCLx, the automatic comparison tests fixed session designs on training data. **Run AI research** requests a model comparison for one eligible pool. Verification requires beating Hold on the test split and at least five of seven start dates.
4. **Review.** One budget is divided across eligible pools within capacity and per-pool limits. Download unsigned transactions when available. The plan never signs or broadcasts them, and a modeled proposal is never counted as a fill.
5. **Monitor.** The dashboard checks every five minutes while open. `npm run portfolio:watch` runs a foreground watcher with the browser closed. **Check now** or **Refresh withdrawals** requests fresh proposals.

**Stop loss.** The trigger is starting USD value × (1 − stop % / 100). At or below it, Ranger locks entries and proposes withdrawing managed LP to idle tokens. Recovery does not unlock it. A stop cannot guarantee an exit price: idle tokens still carry price risk, and no check runs while both the page and watcher are closed.

**Owner setup for transactions.** `SOLANA_OWNER_PUBKEY` enables discovery of the wallet's DLMM positions and unsigned transaction preparation. `SOLANA_POSITION_SIGNERS` maps tracked pools to owner-controlled position signer public keys for opens. `SOLANA_MANAGED_POSITIONS` names position accounts (or DLMM Pro position NFT mints) if discovery fails. Use a dedicated wallet: unrelated transfers, fees and rewards can distort the plan's mark. `STRATEGIST_OWNER_TOKEN` protects writes, so anyone can browse the app but only the owner can change it.
</details>

## Safety and scope

- `allowTokenizedStocksLive` defaults to `true` for the hackathon. Change it in the Policy drawer or with `PUT /api/policy`. `LIVE_TRADING_ENABLED=false` stays the default until the owner enables live signing. [xStocks product legal overview](https://docs.xstocks.fi/docs/product-legal-overview) · [Policy guard](src/engine/policy.ts)
- The [exchange calendar](src/lib/market-hours.ts) covers 2025–26. The snapshot has no earnings calendar, and Ranger places no hedges.
- Deliberately left out: pools outside Meteora, leverage, an external database and promised profits.

## Repository map

| Path | Contents |
| --- | --- |
| [`src/engine`](src/engine) | Agent decisions, strategy rules, policy guard, LP math, volatility and signals |
| [`src/replay`](src/replay) | Replay runner and walk-forward verifier |
| [`src/server`](src/server) | CoinGecko, Meteora and equity clients, agent runner, portfolio service, API handlers |
| [`src/solana`](src/solana) | Meteora DLMM and DLMM Pro, Jupiter, SPL Memo and Privy integrations |
| [`src/app`](src/app), [`src/components`](src/components) | Next.js dashboard |
| [`data/snapshots/v1`](data/snapshots/v1) | Hash-pinned CoinGecko history for the 11 pools and four stocks |
| [`data/replay/v1`](data/replay/v1), [`data/strategist/v1`](data/strategist/v1) | Replay results and the AI strategist dossier |
| [`scripts`](scripts) | CLI entry points behind the `npm run` commands |
| [`tests`](tests) | Vitest suite |
| [`docs/VISION.md`](docs/VISION.md) | Goals, decisions and API contract checks |

Market data provided by the [CoinGecko API](https://www.coingecko.com/en/api).
