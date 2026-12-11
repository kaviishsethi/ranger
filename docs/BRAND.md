# Ranger visual identity

Ranger watches Meteora liquidity across market sessions. The two peaks in the mark echo the edges of a range.

## Assets

- Use [the green mark](../public/logo.svg) on light backgrounds, [the light mark](../public/logo-dark.svg) on dark backgrounds and [the favicon](../public/favicon.svg) in browser tabs.
- The dashboard serves [Geist](../src/app/fonts/OFL.txt) locally. Tabular digits align amounts. Reserve monospace for addresses and technical evidence.
- The [token images](../public/tokens/) come from the CoinGecko image URLs in the v1 snapshot. The pair names remain visible beside them.

## Colors

The [dashboard theme](../src/app/globals.css) defines the palette. Charcoal identifies the primary action. Green marks positive changes and in-range prices. Each position carries a text label alongside its status color. In the range diagram a dark marker locates the last observed price within or outside the green band. Replay charts distinguish strategies by line pattern as well as color.

## Data labels

Explore opens with the [mountain illustration](../public/ranger-range.svg) and a searchable asset directory. Put connected holdings first. Keep historical share prices in the replay benchmarks. Keep Connect wallet visible in the header. Show allocation limits before a plan starts. Label simulations and wallet observations separately. Keep the proposed split distinct from observed value, and use the original token quantity as the holding benchmark. The Pools view shows capital only in pool details, labeled by source. Activity explains manual checks. Historical results belong in Backtests.

## Onchain memos

Receipts written onchain start with `BRAND.memoPrefix` (`ranger`), so anyone can filter the agent's history.

## Archive of earlier names and marks

### 1. Names rejected for clashes (checked on the web)

| Name | Clash |
| --- | --- |
| Weir | weirlabs.run, a Solana agent |
| Vernier | Vernier, LP analytics |
| Sluice | sluice.live, a liquidity tool |
| Plumbline | plumbline.watch, a DeFi monitor |
| Lockgate | a Solana private-credit exit market |
| Vesper | DeFi yield |
| Bridle | a Solana agent layer |
| Trestle | the wTIA bridge |
| Caliper | Hyperledger Caliper |
| Trimtab | Trimtab financial and FinOps tools |

### 2. Round 1: seven names

The shortlist was **Gimbal**, **Watchline**, **Tidewall**, **Stillwatch**, **Sill**, **Lintel** and **Strake**. Four
got first-round marks. Stillwatch shared Watchline's picture, and Lintel and Strake had no picture that held at 16px.
See [`brand-candidates/README.md`](brand-candidates/README.md).

Independent critiques from Gemini, Opus and Codex Sol cut five names and advanced **Gimbal** and **Stillwatch**.

### 3. Round 2: refined marks and the vote

Three marks were redrawn on the 4-unit pixel grid, with contrast checked per mode
([`brand-candidates/round2/`](brand-candidates/round2/README.md)):

- `round2-gimbal-band.svg`: a tilted frame holding a level band.
- `round2-gimbal-bins.svg`: the same frame holding three DLMM bins level.
- `round2-stillwatch-step.svg`: staggered range brackets around a watch line that steps at the open.

Both reviewers chose Stillwatch:

- **Opus** scored Stillwatch 33, against 24 and 22 for the two Gimbal marks. Its 16px pixel inspection found zero
  antialiasing on Stillwatch: the render holds exactly three colors. Gimbal's curved rings cannot be grid-snapped, so
  they always blur. Opus also caught the dark-OS problem that led to the split between `logo.svg` and `favicon.svg`.
- **Codex Sol** found that `usegimbal.app` is a tokenized-stock lending product on Robinhood Chain. That is a clash in
  our own market.
- **Ochre darkened from `#B05109` to `#A44908`.** `#B05109` cleared 4.5:1 on paper by a thin margin (4.62).
  `#A44908` gives 5.27 on paper and 5.94 on white.

`docs/brand-candidates/` stays in the repo as the critique trail.
