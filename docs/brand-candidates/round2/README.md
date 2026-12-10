# Brand candidates, round 2

Round 1 reviews (Opus, Codex Sol and the orchestrator) cut Watchline, Tidewall, Sill, Lintel and Strake. Two names
advance, with three refined marks:

| File | Name | Idea |
| --- | --- | --- |
| [round2-gimbal-band.svg](round2-gimbal-band.svg) | Gimbal | A tilted frame holding a level band |
| [round2-gimbal-bins.svg](round2-gimbal-bins.svg) | Gimbal | The same frame holding three DLMM bins level |
| [round2-stillwatch-step.svg](round2-stillwatch-step.svg) | Stillwatch | Staggered range brackets around a watch line that steps at the open |

## Shared system (fixes for the round 1 critiques)

**Pixel grid.** Each mark uses a `0 0 64 64` viewBox, so at 16px one pixel is 4 units.

- Every straight edge sits on a multiple of 4, so it falls on a pixel boundary at 16, 32, 64 and 128px.
- Nothing is drawn outside `[4, 60]` on either axis, so there is a clear 1px margin at 16px.
- Features centered on an axis are 8 units wide (`28..36`), filling two whole pixels at 16px instead of smearing
  across three.
- Curved strokes (the Gimbal rings) can't be grid-snapped. Their extreme points are snapped instead: the outer ring's
  edges land exactly on 4 and 60.

**Light and dark.** Each file carries one small `<style>` block. `.ink` and `.accent` set `color`, and every shape
paints with `currentColor`, so the light and dark values are each stated once. Light is the default (ink `#15202B`
for paper `#F4F1EA`). Under `@media (prefers-color-scheme: dark)` the ink becomes `#F4F1EA` and the accent switches
to a dark-safe value, for deep slate `#0F1720`. The marks use no gradients, filters, shadows or opacity. The only
mask in the set is a plain black-and-white knockout in the Gimbal files.

## Gimbal, band: `round2-gimbal-band.svg`

- **Outer ring:** `r=26`, 4-unit stroke, edges on 4 and 60.
- **Inner ring:** an ellipse, `rx=12 ry=14`, 4-unit stroke, rotated 20° about the center. It is foreshortened like a
  ring turning on its pivots.
- **Pivot pins:** 8 units wide, on the inner ring's tilted major axis. They bridge an exact **8-unit gap** between
  the inner ring's far edge (radius 16) and the outer ring's inner edge (radius 24), so at 16px the rings are two
  clear pixels apart.
- **Level band:** vermilion, `x 20..44, y 28..36`. It is strictly horizontal, never transformed and pixel-exact at
  16px (6 × 2 px).
- **Slot:** the inner ring opens where the band passes, through a knockout mask (`x 16..48, y 24..40`) that keeps
  the band 4 units (1px) clear of all ink.

Changes from round 1:

- *Pokéball and no-entry readings.* The pins now sit on a tilted axis, and the ring is broken into two hooked arcs.
  Nothing horizontal runs from rim to rim, and the band stops 12 units short of the outer ring on each side. The
  only horizontal is the band, so the picture is the frame moving while the band stays level.
- *First round 2 draft, rejected after rendering.* A narrow ellipse with in-line pins formed one continuous diagonal
  stroke. It read as a ⊘ "prohibited" slash, and a band crossing it made a ⊖.
- *Closed inner ring, rejected.* With the 8-unit ring gap fixed, the inner ring's opening is at most 24 units
  across, so a band inside a closed ring cleared it by only 1 unit (a quarter pixel at 16px). The slot gives the band
  a full pixel of clearance and lets it be 24 units long instead of 16.

## Gimbal, bins: `round2-gimbal-bins.svg`

The frame is identical to the band mark, slot included. Only the vermilion element changes, so the two marks can be
compared directly.

- **Bins:** three columns along the horizontal axis, in a small bell: neighbors `x 20..24` and `40..44`, 8 units tall
  (`y 28..36`), and the active bin `x 28..36`, 16 units tall (`y 24..40`). The gaps are crisp 4-unit columns (1px).
  The active bin is axis-centered and 8 wide.
- **Level:** the group is symmetric about `y=32`, so it holds level while the frame tilts. That is the DLMM picture:
  liquidity concentrated in the active bin and thinning to either side.

Changes from round 1:

- *Bar-chart reading.* Round 1's Tidewall bins read as a bar chart or signal-strength icon because they climbed in
  one direction. These are symmetric and centered on the horizontal axis, not standing on a baseline.
- *Fit.* Three bins with 4-unit gaps need at least 24 units (4 + 4 + 8 + 4 + 4), which is the inner ring's whole
  opening. Without the slot, the side bins merged into the ring at 16px. With it, they keep 4 units of clearance.

**Known limit:** the top and bottom corners of the active bin come within about 1.8 units of the inner ring, near
the pins. A 16-unit bin can't get a full 4 units of clearance unless the inner ring becomes a circle (3.1 units),
which would lose the visible tilt. At 16px the ring's antialiased edge touches the bin's top row there. It reads
fine because the two are different colors.

## Stillwatch, step: `round2-stillwatch-step.svg`

Every edge is on the 4-unit grid, with no curves and no rotation. At 16, 32 and 128px the render has exactly three
colors (paper, ink and accent), so there is no antialiasing anywhere.

- **Upper bracket:** left-aligned. The rail runs `x 12..44, y 8..12`, with one downward return at `x 12..16`, to
  `y 24`.
- **Lower bracket:** right-aligned. The rail runs `x 20..52, y 52..56`, with one upward return at `x 48..52`, from
  `y 40`.
- **Watch line:** ochre, 8 units thick, twice the bracket weight, so it is clearly the subject.
  - *Inside the brackets* (`x 12..52`) it is solid with one step. The left run is at `y 36..44` and the right run at
    `y 20..28`. The riser sits on the `28..36` axis and is 24 units tall. This is the gap at Monday's open, and the
    range recentering on it.
  - *Outside* it is dashed: one 4-unit dash at each edge (`x 4..8` and `56..60`), set off by a 4-unit gap.
- **Clearances:** at least 8 units (2px) between line and rails, and 12 units between line and returns.

Changes from round 1:

- *Viewfinder and collapse readings.* Round 1's mirrored brackets read as a viewfinder or crop frame. The staggered
  rails break the mirror symmetry. What is left is a 180° rotational balance, which reads as deliberate rather than
  as an icon frame.
- *Contrast.* Round 1's amber `#E3A23B` was too light on paper (1.96:1). See the next section.
- *Edge-to-edge line.* Round 1's line ran to `x=2` and `x=62`, past the safe margin. It now stops at 4 and 60.

Judgment calls:

- With 4-unit dashes, 4-unit gaps and a 4-unit margin, the canvas has room for exactly one dash per side. At 128px it
  reads as a dash, and at 16px as a single tick beside the solid line.
- Empty and without the line, the two brackets resemble a "repeat" icon (⟲) with the arrowheads removed. The thick
  stepped line inside makes that unlikely in use, but it is worth a fresh pair of eyes.

## Contrast (WCAG 2.x relative luminance)

The ratio is `(L_lighter + 0.05) / (L_darker + 0.05)`. Paper `#F4F1EA` has `L = 0.8808`, and slate `#0F1720` has
`L = 0.0082`.

| Color | Role | L | vs paper `#F4F1EA` | vs slate `#0F1720` |
| --- | --- | --- | --- | --- |
| `#15202B` | ink, light | 0.0137 | 0.9308 / 0.0637 = **14.62** | 1.09 (not used on slate) |
| `#F4F1EA` | ink, dark | 0.8808 | (not used on paper) | 0.9308 / 0.0582 = **16.00** |
| `#D8462B` | Gimbal accent, light | 0.1915 | 0.9308 / 0.2415 = **3.85** | 0.2415 / 0.0582 = **4.15** |
| `#EE5B3E` | Gimbal accent, dark | 0.2601 | 0.9308 / 0.3101 = **3.00** | 0.3101 / 0.0582 = **5.33** |
| `#B05109` | Stillwatch accent, light | 0.1513 | 0.9308 / 0.2013 = **4.62** | 0.2013 / 0.0582 = **3.46** |
| `#F0A830` | Stillwatch accent, dark | 0.4674 | 0.9308 / 0.5174 = 1.80 | 0.5174 / 0.0582 = **8.89** |

- **In its own mode, every stroke and fill clears 3:1.** Ink is above 14:1, and the Stillwatch light accent clears
  4.5:1.
- **Stillwatch ochre is `#B05109`, not the briefed `#B45309`.** `#B45309` measures 4.45:1 on `#F4F1EA`, just short of
  the 4.5:1 target. It reaches 4.5 against pure white, not against this warmer paper. `#B05109` is the nearest
  uniform darkening that clears it (4.62), and it still passes 3:1 on slate.
- **Across modes:** both light accents clear 3:1 on both backgrounds, so they hold if the light file lands on a dark
  page. `#EE5B3E` sits at exactly 3.00 on paper. `#F0A830` is light-on-dark only.
- **Where the media query reads its scheme:** `prefers-color-scheme` inside an SVG follows the viewer's OS or browser
  setting, not the page behind it. A site with its own theme toggle should inline the SVG and set `color` on `.ink`
  and `.accent` from its theme.

## Verification

- All three files parse as XML (`xml.etree.ElementTree`).
- Rendered in headless Chrome at 16, 32 and 128px:
  - on `#F4F1EA` with `preferredColorScheme` light;
  - on `#0F1720` with `preferredColorScheme` dark, which confirms the media query switches the colors.
- In every render the 4-unit margin is pure background (no clipping). The 16 and 32px renders were checked pixel by
  pixel when enlarged.
