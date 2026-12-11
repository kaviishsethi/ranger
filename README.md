<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg">
  <img src="public/logo.svg" width="64" height="64" alt="Ranger logo">
</picture>

# Ranger

Connect Phantom to discover crypto, tokenized stocks, funds and commodities in your Solana wallet. Ranger scans Meteora pools for each supported holding, estimates liquidity and fees, and flags risks. Choose a holding, quantity and stop loss. Ranger builds a fresh research replay for a new asset when you start a plan. NVDAx, TSLAx, AMZNx and CRCLx also have committed historical benchmarks. Any allocation requires a verified strategy and owner permission.

The dashboard produces proposals. Funds stay in the owner’s wallet or their existing LP positions until the owner executes a transaction.

## Quick start

Use Node **22.18 or later**. Replay and the dashboard can use the committed, immutable [v1 snapshot](data/snapshots/v1/manifest.json) offline after installation. Live market checks require a CoinGecko Pro API key.

```sh
npm install
npm run data:validate && npm run replay:run && npm run strategist:verify && npm test
```

This checks the snapshot's SHA-256 hashes, reruns the deterministic 11-pool replay, verifies the five-pool [tokenized equity dossier](data/strategist/v1/dossier.json), and runs the test suite offline without API keys.

To run the AI Strategist offline or with an LLM key (`OPENCODE_GO_API_KEY` for OpenCode Go `deepseek-v4.1-flash`, `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` in `.env.local`; see [`.env.example`](.env.example)):

```sh
npm run strategist:run -- --mode=offline
# Let the model choose a stock pool, or use --pool=<address> for any tracked pair.
npm run strategist:run -- --mode=live
```

For a single read-only check against live market data across all 11 pools, copy the example environment file and set `COINGECKO_API_KEY` in `.env.local`.

```sh
cp -n .env.example .env.local
```

```sh
npm run agent:run
```

Set `SOLANA_OWNER_PUBKEY` to discover the wallet’s active classic DLMM positions and prepare unsigned transactions. `SOLANA_POSITION_SIGNERS` maps tracked pool addresses to arrays of owner-controlled position signer public keys for opens. `SOLANA_MANAGED_POSITIONS` maps a tracked pool to classic DLMM position accounts for use if discovery fails, or to DLMM Pro position NFT mints for on-chain lookups. A run can return a memo-only or incomplete proposal when an LP action is ineligible or lacks inputs. [Tracked pool addresses](src/lib/pools.ts)

```sh
npm run agent:run -- --mode=propose
```

Start the dashboard with `npm run dev` or `npm run build && npm start`, then open [localhost:3000](http://localhost:3000). **Explore** shows holdings first after connection. Search by name, symbol or mint to check other products without a wallet. **Try a simulation** offers crypto and four benchmark stocks. The stock charts show the underlying US shares. Plans use separate token prices. Ranger keeps one active plan at a time. **Pools** shows the manual monitor, **Activity** explains prior pool decisions and **Backtests** compares historical outcomes.

## Wallet discovery

The [directory](src/server/asset-directory.ts) joins CoinGecko’s tokenized products to Solana mints by coin ID and adds the pinned crypto list. The WETH, WBTC, USDT and JUP icons come from CoinGecko’s coin metadata. The server refreshes on demand after an hour with a Pro key. Offline or on refresh failure, it uses the [dated directory](data/assets/solana.json). Run `npm run assets:refresh` to replace that file with current metadata. This directory contains no price history or trading authority.

Ranger scans initialized SPL Token and Token-2022 accounts, ignores frozen, empty and unlisted balances, and aggregates accounts by mint. If the RPC reports a scaled display balance, Ranger also shows the unscaled quantity used for plan limits. The wallet address goes to the Solana RPC. Pool discovery sends public mints to CoinGecko. Screening runs for up to two holdings at once while Explore is open. It uses deterministic rules and makes no paid model calls.

## Crypto on Solana

**Explore** and **Try a simulation** include SOL, cbBTC, WBTC, WETH, USDC, USDT and JUP. Search BTC or ETH to see the specific Solana tokens. Ranger uses [pinned mint addresses](src/lib/crypto-majors.ts). Coinbase cbBTC and Wormhole WBTC have separate balances, prices and studies. ETH uses Wormhole WETH. Ranger reads Solana wallets only. SOL combines native lamports with the SPL wrapped SOL balance for research. No wrapping or transfer occurs.

Crypto plans use the same quantity, goal and stop controls. Strategies use pool prices around the clock without stock-session rules. If the top two pages of USDC results have no Meteora pools, Ranger checks the known SOL/USDC pool directly and verifies its mints. All crypto plans in Explore are research only. Without a CoinGecko key, SOL and cbBTC simulations use the committed snapshot and save only a reference to its hash.

## Research a newly discovered asset

In **Explore**, search for a product such as AAPLx or select it from your Phantom holdings. Choose **Research strategy**, enter a quantity, goal and stop loss, then **Review plan → Start research**. A simulation works without Phantom. New assets need Solana RPC access and a live CoinGecko key for a current USD quote and pool history.

1. Ranger ranks discovered Meteora pools and selects one before comparing returns. It prefers venues with fee and liquidity data. Even a thin pool can be studied. A missing venue keeps the monitor open for later discovery. Failed history collection retries on a check after an hour.
2. The [collector](src/server/research-history.ts) checks token mints and Meteora pool settings, then fetches up to 180 days of completed hourly candles. It uses a US equity reference only when the CoinGecko product ID and Solana mint match the underlying stock or ETF and a regular-session price is available. Other studies use pool prices alone.
3. With a configured provider, starting research authorizes one model run, which may incur charges. It receives public pool details, limits and training evidence without the wallet address. It can test up to three designs, nominate one or abstain. Without a model or if the model fails, Ranger labels the comparison and uses three fixed designs. A successful study stays pinned even after a rejection.
4. Open **View replay evidence** for the trials and, if a design was selected, its results against holding, a static range and the default policy. The split is chronological, 60% training and 40% testing. Each side needs at least 720 traded hours. Empty intervals do not count. Run `npm run portfolio:verify` to reproduce the active study locally with the saved compressed history and unchanged owner policy. Ending the plan clears this record.

**Limits.** The venue comes from today’s listings. Current fee settings and liquidity are proxies for historical conditions. Recent trades and available liquidity events cover only part of the window. This is a retrospective comparison. A passing result cannot authorize allocation, signing or broadcast for a newly discovered asset. A stop locks monitoring without selling tokens.

## Managing one stock across pools

| Mandate | Proposed allocation |
| --- | --- |
| Preserve exposure | Keep at least 90% of the original tokens outside LP. Use base-only bins above the current price for up to 10%. No upfront swaps. Trading through the range can still convert tokens to quote assets. |
| Maximize yield | Allocate up to the whole quantity within owner, liquidity and swap-cost limits. A swap into the pool’s quote token may be proposed. Yield is not guaranteed. |

1. **Connect or simulate.** Choose **Connect wallet** and approve the public address request in Phantom. Ranger reads available xStocks over Solana RPC and checks the balance again when you start. A wallet plan needs live CoinGecko prices. A configured proposal owner must match the connected address. The connection alone grants no signing rights and does not authenticate owner access. Unsigned transaction preparation still requires the server configuration above. Simulation ignores wallet balances even when a wallet is connected.
2. **Discover and verify.** Each check scans up to two pages of CoinGecko’s top pools for the mint, screening up to five Meteora candidates per page. Additional venues can appear immediately. Only allowlisted venues with a validated historical snapshot and an approved plan-specific strategy can receive a proposal. CRCLx’s tracked venue is depleted. A new listing alone does not make it eligible.
3. **Compare.** For the four benchmark assets, the automatic comparison tests fixed session designs on training data for recommended venues. **Run AI research** requests a separate model comparison for one eligible pool. Both paths use only the original stock quantity at the start of each window and test the selected rules against holding those tokens, the default policy and a static LP. Verification also requires beating Hold on the test split and at least five of seven start dates. The general Backtests tables below use a different 50/50 starting inventory.
4. **Review.** One shared budget is divided across eligible pools, subject to capacity and per-pool limits. Pending withdrawals cannot fund a new proposal. Download unsigned transactions when available. The plan will not sign or broadcast them. While a plan exists, standalone live signing is blocked. A modeled proposal is never counted as a fill.
5. **Monitor.** The dashboard requests a check every five minutes while open and authorized. Disconnecting or switching accounts pauses browser checks for a wallet plan. Reconnect the original address to resume. A separate local watcher runs independently. For a foreground local process with the browser closed, start `npm run portfolio:watch` after creating the plan. Stop it with Ctrl+C. It watches only that plan and exits after a triggered stop or reset. A pending discovery study can use its authorized model run during a later check. Completed research is reused. Use **Check now** or **Refresh withdrawals** to request fresh transaction proposals.

**Stop loss.** The trigger is starting USD value × (1 − stop percentage / 100). On a check at or below that value Ranger locks entries and proposes withdrawing managed LP to idle tokens. Recovery does not unlock it. Withdraw any remaining managed liquidity before ending a wallet plan. Missing or stale marks pause new entries. A stop cannot guarantee an exit price or cap losses. Idle stock and quote tokens remain exposed, and no check runs while both the page and watcher are closed.

The wallet mark counts available stock above the starting unallocated balance, managed position inventory and positive quote balance changes (including native SOL). Use a dedicated wallet and unused, distinct position signer public keys. Unrelated transfers, fees and rewards can distort the result. Only LP accounts matching the configured position signer keys are managed. Keep this local single-owner deployment private. `STRATEGIST_OWNER_TOKEN` protects writes. The dashboard reads plan data without authentication. The [portfolio service](src/server/portfolio.ts) keeps the latest plan and research per venue in a bounded local record.

## How CoinGecko API is used

The [CoinGecko Pro client](src/server/coingecko.ts) uses `https://pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header.

| Endpoint | Role |
| --- | --- |
| `/coins/markets?category=tokenized-products` and `/coins/list?include_platform=true` | Match category members to Solana addresses by ID. Page through up to 20 batches of 250 products. |
| `/simple/token_price/solana` | Price the stock and wallet quote assets by mint. Require a timestamp within five minutes. |
| `/onchain/networks/solana/pools/{addr}` | Check pool, token, and DEX identity and read market metadata. |
| `/onchain/networks/solana/pools/{addr}/ohlcv/hour` | Read hourly USD candles (`currency=usd`) and pair-price candles for non-USD quotes (`currency=token&token=base`) for valuation, volatility, and range sizing. |
| `/onchain/networks/solana/pools/{addr}/trades` | Read recent trades for volume and buy/sell pressure. |
| `/onchain/networks/solana/pools/{addr}/trades/range` | Sample trades from historical windows for the replay. |
| `/onchain/networks/solana/pools/{addr}/liquidity_events` | Detect liquidity outflows and reconstruct historical DLMM Pro TVL from add/remove events. |
| `/onchain/networks/solana/tokens/{mint}/pools` | Discover, screen, and rank candidate Meteora pools for a token (live or via committed snapshot fallback). |
| `/rwas/{id}` | Match a stock ticker to its Solana mint. Snapshot market totals stay out of training. |
| `/insights` | Attach matching notes to receipts as optional context for market moves. |

The snapshot's contract checks recorded HTTP 200 and real add/remove events for `meteora-dlmm-pro` (97 events for Pro #1 and 13 for Pro #2). Classic `meteora` DLMM returned HTTP 400 with `"Liquidity events are not tracked for this network or DEX."` Ranger records `liquidityEventsSupported: false` and skips that signal for those pools. Classic `pool_fee_percentage` is `null`, so Ranger reads bin steps and fee tiers from `https://dlmm.datapi.meteora.ag/pools/{addr}` for classic DLMM and Solana account state for DLMM Pro. [Snapshot validation report](data/snapshots/v1/validation-report.json)

While the equity market is closed, Ranger anchors spreads to the last completed NYSE/Nasdaq regular-session close from Yahoo Finance's unofficial v8 chart endpoint (`https://query1.finance.yahoo.com/v8/finance/chart/{symbol}`, with `interval=1h&range=1y&includePrePost=true`). The confirmed after-hours strategy also checks the latest completed post-market price. The optional Pyth Pro adapter accepts `PYTH_API_KEY` for overnight price context. [Equity reference client](src/server/equity-ref.ts)

Market data provided by the [CoinGecko API](https://www.coingecko.com/en/api).

## How Solana is used

| Integration | Role |
| --- | --- |
| Meteora DLMM, `@meteora-ag/dlmm` v1.9.14 | Build liquidity opens, withdrawals, and rebalances for `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`. |
| Meteora DLMM Pro, `@meteora-ag/dlmm-pro-sdk` v0.1.4 | Read tick and fee settings from Solana and build LP transactions for `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n`. |
| Jupiter Swap API v1 | Quote and build inventory swaps using `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`. The proposal builder enforces the `maxSwapCostBps` policy cap on quoted swaps. |
| SPL Memo | Build an onchain receipt with a compact `ranger\|v1\|...` payload for program `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`. Given a transaction signature, `POST /api/memo/verify` checks via Solana RPC that the transaction contains the exact memo. |
| Privy | [`scripts/privy-setup.ts`](scripts/privy-setup.ts) creates a revocable Key Quorum and an allowlist policy for Meteora, Jupiter, Memo, and required helper instructions. The owner attaches the signer and policy to their wallet. |

- **`propose`** is the default. It checks Solana mainnet pools, records the observed or evaluated position, and prepares unsigned Meteora, Jupiter, and SPL Memo transactions as needed. When owner policy disables stock execution, stock proposals carry only the unsigned receipt memo.
- **`live`** requires eligible pools, `LIVE_TRADING_ENABLED=true`, and a configured Privy signer and policy. Privy signs prepared transactions with the owner wallet key under the allowlist policy. Position opens can still need additional position signatures. **The runner performs signing only and never broadcasts transactions automatically.** [Agent runner](src/server/agent-runner.ts)

## AI Strategist, pool discovery, and walk-forward verification

In **Backtests**, choose **Let AI choose a stock** and run the strategist. It can pick NVDAx / USDC, NVDAx / SOL, TSLAx / SOL or AMZNx / SOL within the owner’s allowlist. Offline verification also includes the depleted CRCLx / SOL pool as a safety check. Select a crypto pool explicitly for research on that pair. Monitoring and the baseline replay still cover all 11 pools.

For each stock the agent can inspect matched hours and median absolute gaps between traded pool prices in USD and completed stock candles, separately for regular and post-market hours. Only the training window is visible to the model. The [strategy rules](src/engine/strategy.ts) combine four decisions.

| Decision | Choices |
| --- | --- |
| Stock session | Withdraw to idle tokens before the close, or retain an existing position into post-market trading while both the regular close and fresh post-market price agree with the pool within the owner’s spread cap. |
| Entry and re-entry | Enter when eligible, or wait for three consecutive traded hourly closes showing two increases. Both stock designs require a settled regular session with a fresh stock price. |
| Range placement | Center the range, follow or fade the 24-hour pair move, or shift toward the stock price converted into quote units. Width limits still apply. Pre-close widening stays symmetric. |
| Recenter | React to a breakout beyond the 0.5% buffer, wait for two traded closes beyond the same edge, or keep the range through price breaks. Safety exits and session rules take priority. |

At the exact close, the just-completed regular candle can confirm an existing position. Subsequent after-hours checks require a completed post-market candle less than an hour old. Missing or untraded pool hours trigger a withdrawal under either stock design. Weekend protection takes priority. **Idle tokens still carry price risk.** A stock print is a reference, with no assumption of guaranteed redemption at that price. The [exchange calendar](src/lib/market-hours.ts) covers 2025–26. The snapshot has no earnings calendar and Ranger places no hedges.

The model has seven research calls including up to three simulations. A stock nomination requires trials of both session rules on the same pool. For crypto it must compare two distinct designs using the three non-session decisions without the stock reference option. The model selects an exact trial by ID or abstains. Only the nominee goes through held-out testing. The Backtests view and CLI retain training comparisons and rationale, including rejected ideas.

The [verifier](src/replay/verifier.ts) and live checks share the same engine. The [policy validator](src/engine/policy.ts) rejects unknown rules and any loosening of owner safety limits. Only the owner can apply an approved proposal after deterministic re-verification. Editing base policy invalidates installed profiles. The model cannot submit code, construct transactions or change signing permissions. A live strategist run does not trade.

- **Provider-agnostic live tool-use + offline reproducibility.** Native `fetch` adapters support OpenCode Go (`OPENCODE_GO_API_KEY`, defaulting to `https://opencode.ai/zen/go/v1` and `deepseek-v4.1-flash`), Anthropic (`ANTHROPIC_API_KEY`), and OpenAI-compatible (`OPENAI_API_KEY`, optional `STRATEGIST_BASE_URL`, `STRATEGIST_MODEL`) tool-use APIs with strict turn/tool/timeout budgets and five read-only deterministic tools (`inspect_pool_regime`, `inspect_mistakes_audit`, `screen_candidate_pools`, `simulate_strategy_proposal`, `read_coingecko_insights`). Without an LLM key, Ranger evaluates a fixed offline benchmark suite and verifies the committed [`data/strategist/v1/dossier.json`](data/strategist/v1/dossier.json) with explicit provenance labels (`live_llm`, `committed_dossier`, `deterministic_fallback`).
- **Anti-overfitting walk-forward gates.** Every candidate is tested on chronological **60% train / 40% held-out test** splits, identical starting endowments, **7 test start offsets** (0–144h, requiring at least 2 distinct outcomes, nonzero default offset noise, and ≤1 synthetic start), a **single-day jackknife concentration check** (edge must survive removing the single best day and exceed offset noise), a **$100 per-pool max drawdown tolerance**, independent dead-pool protection checks, and **0.25× / 4× depth stress tests** for all blueprints and exit-cost rules. Pools with fewer than **720 observed candles in either train or test** or fewer than **2 changed test decisions** (including NVDAx/USDC at 328 real train candles, DLMM Pro #1 at 56 real test candles, DLMM Pro #2 at 29, and MELANIA/TRUMP at 629) are marked `insufficient_sample` and can veto on safety failures but never approve.

### Offline verification results

The [offline dossier](data/strategist/v1/dossier.json) compares 12 fixed hypotheses with the default policy across five stock pools. Of **60 scorecards**, **28 were rejected**, **32 had insufficient evidence** and **none passed**. All 12 portfolio tests failed at least one check. The owner’s bounds blocked a separate 5% spread control before replay. Repeated runs use the same history and provide no fresh independent evidence.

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

### Tracked pool screening summary (trailing 30-day causal rubric, base fee only)

Mint discovery defaults to NVDAx when no mint is supplied. `GET /api/pools/discover?scope=tracked` (offline) and `GET /api/pools/discover?mint=<mint>&mode=auto` (live CoinGecko + Meteora enrichment with snapshot fallback) rank Meteora pools using trailing 30-day base fees (excluding Meteora dynamic fees) versus concentrated ±10% quadratic LVR, modeled exit capacity at 100 bps, real-candle coverage (requiring ≥75% for recommendation), pool age, DLMM Pro liquidity-event support, and risk flags:

| Tier | Tracked pools |
| --- | --- |
| **Recommended** | NVDAx / SOL (91, Fee/LVR 1.28×), cbBTC / SOL (88, Fee/LVR 1.14×) |
| **Watchlist** | SOL / USDC (75, base-fee-only 30d Fee/LVR 0.49×), SOL / USDC 10bp (74), TSLAx / SOL (72, high exit cost), NVDAx / USDC (71), SOL / USDC DLMM Pro #2 (60, short history / thin TVL) |
| **Avoid** | SOL / USDC DLMM Pro #1 (57, liquidity outflow / short history), AMZNx / SOL (39, chronic drought / stale prints), MELANIA / TRUMP (0, dead pool), CRCLx / SOL (0, dead pool) |

## Replay results

Each strategy starts with **$10,000 per pool**, split **50/50** by value between the two tokens. Hold keeps the starting token quantities, and Static Range opens a fixed ±10% range snapped to Meteora bins. Fees, impermanent loss (IL), swap costs, and action counts are for Ranger. The 11 pools include the dead CRCLx / SOL and MELANIA / TRUMP pools and both DLMM Pro pools. [Full replay results](data/replay/v1/results.json)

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

Each window starts two hours before the Friday or pre-holiday regular close and ends 30 minutes after the next regular open. The active subset requires a Ranger position at the start of the window. The per-pool rows cover all windows, including windows after the agent had already exited. Gap loss avoided measures the P&L difference excluding fees, and fees forgone measures Static Range fees minus Ranger fees.

| Scope | Windows | Ranger P&L | Static Range P&L | Hold P&L | Gap loss avoided | Fees forgone | Net vs Static Range | Beat / trailed | Mean absolute Monday gap | Max absolute weekend spread |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Active Friday-close windows | 60 | −$2,215.67 | −$2,469.63 | −$2,232.27 | +$654.10 | $400.22 | +$253.96 | 27 / 33 | 1.465% | 6.54% |
| All windows | 250 | −$1,356.01 | −$705.56 | +$1,897.37 | −$162.22 | $488.32 | −$650.45 | 106 / 111 | 1.883% (1.88% at two decimals) | 34.13% |
| NVDAx / USDC | 42 | +$936.97 | +$621.06 | −$465.11 | +$316.24 | $0.35 | +$315.91 | 5 / 4 | 2.142% | 33.86% |
| NVDAx / SOL | 52 | −$327.04 | −$682.61 | −$233.98 | +$347.15 | −$8.34 | +$355.57 | 25 / 27 | 1.962% | 34.13% |
| TSLAx / SOL | 52 | −$1,833.20 | −$38.32 | −$446.59 | −$1,303.90 | $490.97 | −$1,794.88 | 23 / 29 | 1.481% | 11.86% |
| AMZNx / SOL | 52 | −$132.74 | −$732.76 | +$1,364.96 | +$602.79 | $2.76 | +$600.02 | 26 / 26 | 1.075% | 22.13% |
| CRCLx / SOL | 52 | $0.00 | +$127.07 | +$1,678.09 | −$124.50 | $2.58 | −$127.07 | 27 / 25 | 2.805% | 30.75% |

**Short history.** NVDAx / SOL, TSLAx / SOL, and AMZNx / SOL launched July 9, 2025, and CRCLx / SOL launched July 17, 2025. The snapshot has hourly candles for those pools from December 10, 2025. NVDAx / USDC launched February 18, 2026, and its hourly candles start that day. All five series end December 10, 2026. Treat this as a small descriptive sample.

### Mistakes, false exits, and methodology caveats

The audit compares each danger exit, weekend park, and recenter with keeping the prior position and accruing fees for 24 hours, or until 30 minutes after Monday's open for a weekend park.

| Audit outcome | Count | Net benefit |
| --- | ---: | ---: |
| Helpful exits | 33 | +$1,235.64 |
| Gaps avoided | 31 | +$800.71 |
| Helpful recenters | 22 | +$1,223.16 |
| False exits | 75 | −$3,780.76 |
| Churn losses | 31 | −$2,292.70 |

- **Worst audited action.** A MELANIA / TRUMP danger exit cost −$698.52 relative to holding the prior LP position over the audit window.
- **Largest audited benefit.** A TSLAx / SOL danger exit added +$366.88 versus the prior position. The validation report flags the triggering March 3, 2026, 10:00 UTC candle as a price dislocation at **−52.20%** versus the last regular close (raw spread **−52.19520116233386%**).
- **TVL and fees.** Classic DLMM applies snapshot-time Meteora TVL to the entire history. DLMM Pro reconstructs TVL backward from CoinGecko liquidity events. Replay models liquidity uniformly across the chosen range and uses LP base fees net of the protocol share, excluding dynamic fees.
- **Price and execution assumptions.** Decisions use completed hourly candles and evidence available at the candle close. Missing trade hours carry the prior close with zero volume. Swaps use modeled fees and slippage, and terminal equity is marked to market before exit costs.
- **Snapshot evidence.** CoinGecko RWA prices are a single capture after the last candle, so historical equity spreads use Yahoo Finance bars. The 20 CoinGecko Insights notes were all posted December 10, 2026, and matched 0 replay receipts.

## Eligibility, safety, and scope

`allowTokenizedStocksLive` defaults to `true` for the hackathon demo. Change it in the Policy drawer or with `PUT /api/policy`. `LIVE_TRADING_ENABLED=false` is the separate default until the owner enables live signing. [xStocks product legal overview](https://docs.xstocks.fi/docs/product-legal-overview) · [Policy guard](src/engine/policy.ts)

Deliberately left out are pools outside Meteora, leverage, an external database, and promised profits.
