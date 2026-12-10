# Stillwatch: brand

Decided December 10, 2026. The product is **Stillwatch**. "Ranger" was the working name. The repository folder stays
`ranger` because that is the registered project, so paths, scripts and the git remote keep it. Code reads every brand
value from [`src/lib/brand.ts`](../src/lib/brand.ts).

> **Tagline:** Keeps your Meteora liquidity in range — even while Wall Street sleeps.

**Why the name:** a quiet, autonomous night watch over positions. The agent keeps watch while the reference market is
closed and acts on its own, calmly, from data.

## The mark

| File | Use |
| --- | --- |
| [`public/logo.svg`](../public/logo.svg) | Logo on the dashboard and README. Always light colors. |
| [`public/favicon.svg`](../public/favicon.svg) | Browser tab. Follows the OS light or dark setting. |

Both files draw the same two paths on a `0 0 64 64` viewBox. Every edge sits on the 4-unit grid (one pixel at 16px),
with no curves, rotation, gradients or opacity. Nothing is drawn outside `[4, 60]`, which leaves a 1px margin at 16px.

- **Range brackets (ink):** two staggered rails. The upper rail is left-aligned with a downward return, and the lower
  rail is right-aligned with an upward return. The stagger gives a 180° rotational balance instead of a mirrored
  viewfinder.
- **Watch line (accent):** 8 units thick, twice the bracket weight. Inside the brackets it is solid with one 24-unit
  step on the `28..36` axis: the gap at Monday's open, and the range recentering on it. Outside the brackets it is a
  single dash on each side: the price still moving while the market is closed.

The full geometry and its clearances are in
[`brand-candidates/round2/README.md`](brand-candidates/round2/README.md#stillwatch-step-round2-stillwatch-stepsvg).

### Why two files

`prefers-color-scheme` inside an SVG follows the viewer's OS, not the page behind it. The dashboard is always light,
so a logo with a dark-mode query would switch to paper-colored brackets on a paper page for anyone whose OS is dark,
and the brackets would vanish. So:

- **`logo.svg` has fixed light colors and no media query.** Its colors are `color` presentation attributes on the
  `.ink` and `.accent` paths, which paint with `currentColor`. The file has no `<style>` block and no `id`, so it can
  be inlined without leaking global CSS or clashing ids, and page CSS on `.ink` / `.accent` overrides its colors.
- **`favicon.svg` keeps the media query**, because a browser tab does follow the OS theme.

## Colors

| Token (`BRAND.colors`) | Hex | Role | vs paper `#F4F1EA` | vs white | vs slate `#0F1720` |
| --- | --- | --- | --- | --- | --- |
| `ink` | `#15202B` | Brackets and text on light | **14.62** | **16.49** | not used |
| `accentLight` | `#A44908` | Ochre watch line on light | **5.27** | **5.94** | 3.04 |
| `accentDark` | `#F0A830` | Amber watch line on dark (favicon only) | not used | not used | **8.89** |
| `paper` | `#F4F1EA` | Light surface; ink on dark | n/a | n/a | **16.00** |
| `slate` | `#0F1720` | Dark surface | n/a | n/a | n/a |

Ratios are WCAG 2.x relative-luminance contrast, recomputed for this file. Every color clears 4.5:1 in its own mode.

## Onchain memos

Receipts written onchain start with `BRAND.memoPrefix` (`stillwatch`), so anyone can filter the agent's history.

## How the name and mark were chosen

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
