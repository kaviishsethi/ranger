<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg">
  <img src="public/logo.svg" width="64" height="64" alt="Ranger logo">
</picture>

# Ranger

An autonomous agent that keeps your Meteora liquidity in range — including tokenized-stock pools that trade while Wall Street sleeps.

Ranger uses volatility to size ranges, recenters when prices move outside them, and can park liquidity before a weekend or exit on danger signals. Each action records its reason, source endpoints, timestamps, and input values.

## Quick start

Use Node **22.18 or later**. Replay and the dashboard can use the committed, immutable [v1 snapshot](data/snapshots/v1/manifest.json) offline after installation. Live market checks require a CoinGecko Pro API key.

```sh
npm install
npm run data:validate && npm run replay:run && npm run strategist:verify && npm test
```

This checks the snapshot's SHA-256 hashes, reruns the deterministic 11-pool replay, verifies the committed [AI Strategist dossier](data/strategist/v1/dossier.json), and runs all 128 unit and integration tests—fully offline with no API keys required.

To run the AI Strategist offline or with an LLM key (`OPENCODE_GO_API_KEY` for OpenCode Go `deepseek-v4.1-flash`, `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` in `.env.local`; see [`.env.example`](.env.example)):

```sh
npm run strategist:run -- --mode=offline
# Or live tool-use exploration when ANTHROPIC_API_KEY or OPENAI_API_KEY is set:
npm run strategist:run -- --mode=live
```

For a single read-only check against live market data across all 11 pools, copy the example environment file and set `COINGECKO_API_KEY` in `.env.local`.

```sh
cp .env.example .env.local
```

```sh
npm run agent:run
```

Set `SOLANA_OWNER_PUBKEY` to discover the wallet’s active classic DLMM positions and prepare unsigned transactions. `SOLANA_POSITION_SIGNERS` maps tracked pool addresses to arrays of owner-controlled position signer public keys for opens. `SOLANA_MANAGED_POSITIONS` maps a tracked pool to classic DLMM position accounts for use if discovery fails, or to DLMM Pro position NFT mints for on-chain lookups. A run can return a memo-only or incomplete proposal when an LP action is ineligible or lacks inputs. [Tracked pool addresses](src/lib/pools.ts)

```sh
npm run agent:run -- --mode=propose
```

Start the dashboard with `npm run dev` or `npm run build && npm start`, then open [localhost:3000](http://localhost:3000). **Positions** shows tracked ranges and the **Discover pools** screening workflow, **Receipts** shows the evidence behind decisions and any unsigned or signed proposals, and **Scorecard** compares replay performance with both baselines alongside the **AI Strategist & walk-forward verification** ledger.

## How CoinGecko API is used

The [CoinGecko Pro client](src/server/coingecko.ts) uses `https://pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header.

| Endpoint | Role |
| --- | --- |
| `/onchain/networks/solana/pools/{addr}` | Check pool, token, and DEX identity and read market metadata. |
| `/onchain/networks/solana/pools/{addr}/ohlcv/hour` | Read hourly USD candles (`currency=usd`) and pair-price candles for non-USD quotes (`currency=token&token=base`) for valuation, volatility, and range sizing. |
| `/onchain/networks/solana/pools/{addr}/trades` | Read recent trades for volume and buy/sell pressure. |
| `/onchain/networks/solana/pools/{addr}/trades/range` | Sample trades from historical windows for the replay. |
| `/onchain/networks/solana/pools/{addr}/liquidity_events` | Detect liquidity outflows and reconstruct historical DLMM Pro TVL from add/remove events. |
| `/onchain/networks/solana/tokens/{mint}/pools` | Discover, screen, and rank candidate Meteora pools for a token (live or via committed snapshot fallback). |
| `/rwas/{id}` | Capture tokenized-stock metadata and market prices at snapshot time. |
| `/insights` | Attach matching notes to receipts as optional context for market moves. |

The snapshot's contract checks recorded HTTP 200 and real add/remove events for `meteora-dlmm-pro` (97 events for Pro #1 and 13 for Pro #2). Classic `meteora` DLMM returned HTTP 400 with `"Liquidity events are not tracked for this network or DEX."` Ranger records `liquidityEventsSupported: false` and skips that signal for those pools. Classic `pool_fee_percentage` is `null`, so Ranger reads bin steps and fee tiers from `https://dlmm.datapi.meteora.ag/pools/{addr}` for classic DLMM and Solana account state for DLMM Pro. [Snapshot validation report](data/snapshots/v1/validation-report.json)

While the equity market is closed, Ranger anchors spreads to the last completed NYSE/Nasdaq regular-session close from Yahoo Finance's unofficial v8 chart endpoint (`https://query1.finance.yahoo.com/v8/finance/chart/{symbol}`, with `interval=1h&range=1y&includePrePost=true`). Extended-hours prints are secondary context. The optional Pyth Pro adapter accepts `PYTH_API_KEY` for overnight price context. [Equity reference client](src/server/equity-ref.ts)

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

Ranger layers an auditable **AI Strategist & Pool Discovery** workflow on top of its deterministic LP engine while preserving a hard safety boundary:

- **Strict separation of concerns.** The strategist (`src/server/strategist.ts`, `src/server/strategist-llm.ts`) researches regimes, screens candidate Meteora pools (`src/server/pool-screener.ts`), diagnoses replay mistakes on the **60% training split** during live LLM runs, proposes bounded per-pool policy overrides, and explains decisions. Every proposal is independently scored out-of-sample by the deterministic verifier (`src/replay/verifier.ts`) and bounded by [`POLICY_BOUNDS`](src/lib/policy-bounds.ts) with tightening-only owner safety limits (`maxCapitalPerPoolUsd`, `maxSwapCostBps`, `minRebalanceIntervalSec`, `maxClosedSpreadPct`, `minDailyVolumeUsd`, `maxExitCostBps`, and `enforceExitCapacity`). Installed profiles store `ownerPolicySha256` and are automatically invalidated if the owner edits base policy. An LLM can never construct transactions, bypass Privy allowlists, or activate unverified overrides.
- **Provider-agnostic live tool-use + offline reproducibility.** Native `fetch` adapters support OpenCode Go (`OPENCODE_GO_API_KEY`, defaulting to `https://opencode.ai/zen/go/v1` and `deepseek-v4.1-flash`), Anthropic (`ANTHROPIC_API_KEY`), and OpenAI-compatible (`OPENAI_API_KEY`, optional `STRATEGIST_BASE_URL`, `STRATEGIST_MODEL`) tool-use APIs with strict turn/tool/timeout budgets and five read-only deterministic tools (`inspect_pool_regime`, `inspect_mistakes_audit`, `screen_candidate_pools`, `simulate_strategy_proposal`, `read_coingecko_insights`). Without an LLM key, Ranger evaluates a fixed offline benchmark suite and verifies the committed [`data/strategist/v1/dossier.json`](data/strategist/v1/dossier.json) with explicit provenance labels (`live_llm`, `committed_dossier`, `deterministic_fallback`).
- **Anti-overfitting walk-forward gates.** Every candidate is tested on chronological **60% train / 40% held-out test** splits, identical starting endowments, **7 test start offsets** (0–144h, requiring at least 2 distinct outcomes, nonzero default offset noise, and ≤1 synthetic start), a **single-day jackknife concentration check** (edge must survive removing the single best day and exceed offset noise), a **$100 per-pool max drawdown tolerance**, independent dead-pool protection checks, and **0.25× / 4× depth stress tests** for exit-cost rules. Pools with fewer than **720 observed candles in both train and test** or fewer than **2 changed test decisions** (including NVDAx/USDC at 328 real train candles, DLMM Pro #1 at 56 real test candles, DLMM Pro #2 at 29, and MELANIA/TRUMP at 629) are marked `insufficient_sample` and can veto on safety failures but never approve.

Across **66 evaluated pool×hypothesis scorecards** in [`data/strategist/v1/dossier.json`](data/strategist/v1/dossier.json), **0 pool overrides were approved**, **19 were rejected**, **47 had insufficient sample**, **1 hypothesis (`closed_spread_5pct`) was blocked before replay by tightening-only owner safety bounds**, and **all 6 uniform portfolio-wide hypotheses were rejected**. Rather than rubber-stamping fragile single-event or synthetic-start wins, Ranger keeps all pools on base owner policy until a candidate clears every held-out gate:

### Portfolio-wide hypotheses tested and rejected (honest anti-overfitting audit)

| Portfolio-wide hypothesis | Train Δ (60%) | Test OOS Δ (40%) | Full period Δ | Failed gates |
| --- | ---: | ---: | ---: | --- |
| Exit-cost-aware drought handling (`maxExitCostBps: 100`) | +$1,635.08 | −$148.41 | +$983.63 | OOS edge, drawdown, depth 0.25×/4× |
| Drought handling + exit-capacity gate | +$1,742.35 | +$529.76 | +$1,071.50 | Drawdown (+$273.79 NVDAx/SOL, +$351.79 TSLAx/SOL > $100 cap), depth 0.25×/4× |
| 3σ volatility ranges (`rangeSigmaMultiplier: 3`) | +$156.92 | −$1,256.96 | −$593.07 | OOS edge, drawdown |
| 48h rebalance cooldown (`minRebalanceIntervalSec: 172800`) | +$1,957.11 | −$442.98 | +$1,410.07 | OOS edge, drawdown |
| 1.5% tightened closed spread (`maxClosedSpreadPct: 1.5`) | +$251.50 | −$8.26 | +$135.47 | OOS edge |
| 96h volatility lookback (`volatilityLookbackHours: 96`) | −$489.79 | +$180.72 | +$30.34 | OOS edge, train consistency |
| 5% widened closed spread (`maxClosedSpreadPct: 5`) | — | — | — | Blocked before replay (`Pool overrides may only tighten owner safety limits`) |

### Tracked pool screening summary (trailing 30-day causal rubric, base fee only)

`GET /api/pools/discover?scope=tracked` (offline) and `GET /api/pools/discover?mint=<mint>&mode=auto` (live CoinGecko + Meteora enrichment with snapshot fallback) rank Meteora pools using trailing 30-day base fees (excluding Meteora dynamic fees) versus concentrated ±10% quadratic LVR, modeled exit capacity at 100 bps, real-candle coverage (requiring ≥75% for recommendation), pool age, DLMM Pro liquidity-event support, and risk flags:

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
