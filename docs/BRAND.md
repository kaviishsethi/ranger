# Stillwatch: brand

Decided December 10, 2026. The product is **Stillwatch**. "Ranger" was the working name. The repository folder stays
`ranger` because that is the registered project, so paths, scripts and the git remote keep it. Code reads every brand
value (name, tagline, memo prefix, the mark's light colors) from [`src/lib/brand.ts`](../src/lib/brand.ts). The
dashboard palette lives in the `@theme` tokens of [`src/app/globals.css`](../src/app/globals.css).

> **Tagline:** Keeps your Meteora liquidity in range — even while Wall Street sleeps.

**Why the name:** a quiet, autonomous night watch over positions. The agent keeps watch while the reference market is
closed and acts on its own, calmly, from data.

## The mark

| File | Use |
| --- | --- |
| [`public/logo.svg`](../public/logo.svg) | Light contexts: README in light mode, print, paper. Fixed light colors. |
| [`public/logo-dark.svg`](../public/logo-dark.svg) | Dark contexts: README in dark mode (GitHub `<picture>`), dark slides. Fixed night colors. |
| [`public/favicon.svg`](../public/favicon.svg) | Browser tab. Adapts to the OS light or dark setting. |
| `Mark` in [`src/components/ui.tsx`](../src/components/ui.tsx) | The dashboard header. Inline SVG in the night colors, no file request. |

All four draw the same two paths on a `0 0 64 64` viewBox. Every edge sits on the 4-unit grid (one pixel at 16px),
with no curves, rotation, gradients or opacity. Nothing is drawn outside `[4, 60]`, which leaves a 1px margin at 16px.

- **Range brackets (ink):** two staggered rails. The upper rail is left-aligned with a downward return, and the lower
  rail is right-aligned with an upward return. The stagger gives a 180° rotational balance instead of a mirrored
  viewfinder.
- **Watch line (accent):** 8 units thick, twice the bracket weight. Inside the brackets it is solid with one 24-unit
  step on the `28..36` axis: the gap at Monday's open, and the range recentering on it. Outside the brackets it is a
  single dash on each side: the price still moving while the market is closed.

The full geometry and its clearances are in
[`brand-candidates/round2/README.md`](brand-candidates/round2/README.md#stillwatch-step-round2-stillwatch-stepsvg).

### Why fixed-color files

`prefers-color-scheme` inside an SVG follows the viewer's OS, not the page behind it. A logo with a dark-mode query
would switch to light brackets on a light README for anyone whose OS is dark, and the brackets would vanish. So:

- **`logo.svg` and `logo-dark.svg` have fixed colors and no media query.** Each picks one surface. Their colors are
  `color` presentation attributes on the `.ink` and `.accent` paths, which paint with `currentColor`. Neither file has
  a `<style>` block or an `id`, so they can be inlined without leaking global CSS or clashing ids, and page CSS on
  `.ink` / `.accent` overrides their colors. The README picks between them with
  `<picture><source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg">`, which follows GitHub's theme.
- **`favicon.svg` keeps the media query**, because a browser tab does follow the OS theme.

## Colors

### The mark

| Token (`BRAND.colors`) | Hex | Role | vs paper `#F4F1EA` | vs white | vs ground `#171721` |
| --- | --- | --- | --- | --- | --- |
| `ink` | `#15202B` | Brackets on light (`logo.svg`, favicon light) | **14.62** | **16.49** | not used |
| `accentLight` | `#A44908` | Ochre watch line on light | **5.27** | **5.94** | not used |
| `accentDark` | `#F0A830` | Amber watch line on dark (`logo-dark.svg`, dashboard, favicon dark) | not used | not used | **8.76** |
| `paper` | `#F4F1EA` | Light surface; brackets in the dark favicon | n/a | n/a | n/a |
| (dashboard `ink`) | `#ededf3` | Brackets on dark (`logo-dark.svg`, dashboard `Mark`) | not used | not used | **15.25** |

### The dashboard

The dashboard is night-only: an indigo-black ground with lilac-white ink, extracted from the Mercury canvas in
[`taste/mercury/`](../taste/mercury/index.html). Tokens are in `src/app/globals.css`.

| Token | Hex | Role | Contrast |
| --- | --- | --- | --- |
| `ground` | `#171721` | Page ground | n/a |
| `raised` / `panel` | `#1e1e2a` / `#2b2c3c` | Tags and drawers / cards, lists, tables | n/a |
| `glass` | `#3d3e4b` | Secondary pill controls (hover `#494958`) | n/a |
| `ink` | `#ededf3` | Titles, figures | **15.25** on ground, **11.78** on panel |
| `ink-soft` | `#c3c3cc` | Body text | **10.16** on ground, **7.85** on panel |
| `muted` | `#9294ab` | Labels, fine print | **5.97** on ground, **4.61** on panel |
| `accent` | `#5266eb` | The one primary action (Run check, Save), white label | **4.71** white on accent |
| `amber` | `#F0A830` | The Stillwatch watch line; weekend and parked states | **8.76** on ground |
| `green` / `coral` / `lilac` | `#89cda8` / `#e07a7a` / `#cdddff` | Status dots and signed figures; lilac is the focus ring | coral **4.73** on panel |

Blue appears on one control per screen. Amber is the brand, never a button. Depth is fill steps plus a 20px backdrop
blur, never drop shadows. Ratios are WCAG 2.x relative-luminance contrast, recomputed for this file.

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
