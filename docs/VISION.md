# Ranger: vision and path

Updated December 10, 2026. "Ranger" is a working name. This file is the source of truth for what we are building and
why. Change it when a decision changes.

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
- **Receipts.** Every action records the exact data behind it (endpoint, timestamp, values) and a one-line reason. The dashboard is a timeline of those receipts.
- **Scorecard.** Fees earned against impermanent loss and swap costs, compared with simply holding and with a static range that is never touched.

Keep the dashboard minimal: the positions, the receipts timeline and the scorecard.

## 4. Proving it acts reliably

Replay the agent over real pool history from CoinGecko (pool OHLCV, trades and liquidity events, including dead pools), against two baselines: holding, and a static range.

- Report the numbers exactly as produced, losses included.
- For stock pools, report the weekend-gap results separately. Those pools only date back to mid-2025, so say how short the history is.
- Show the agent's own mistakes and false exits next to its wins.

## 5. How we use CoinGecko

- **Pool data and OHLCV** for volatility and range sizing.
- **Pool trades** and **liquidity events** (add and remove, Analyst plan) for danger signals.
- **A token's top pools** to find and compare Meteora pools.
- **Tokenized-stock and RWA data** for the stock leg.
- **Coin Insights**, optionally, to explain sharp moves in a receipt.

A reference price for the underlying stock may need another source, such as Pyth's equity feeds, which also serve as an independent onchain check. Confirm exact endpoints, history depth and plan limits before building.

## 6. How we use Solana

- **The Meteora DLMM SDK** to open, rebalance and close positions.
- **Jupiter** for any swap needed to rebalance the two sides.
- **A signer the owner can revoke**, limited to Meteora and Jupiter (Folio's Privy policy pattern is a reference), or a mode where it only proposes and the owner approves.
- **Receipts written onchain** (a memo or account) so anyone can check the agent's history.

## 7. Stop and ask before building

- **Eligibility.** Several tokenized-stock issuers, xStocks included, exclude US persons. Check the terms before the agent trades any stock pool from this account. If it can't trade them here, stock pools run in replay or simulation mode and live trading uses crypto pairs. Never work around a restriction.
- **Reference price outside market hours.** Decide what counts as "the real price" when the market is closed: the last close, or an overnight venue.

## 8. Deliberately left out

- **Pools outside Meteora** for the first version.
- **Leverage.**
- **Promised profits.**
