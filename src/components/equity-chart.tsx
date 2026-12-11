"use client";

import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import {
  CartesianGrid, Line, LineChart, ReferenceDot, ReferenceLine, ResponsiveContainer, XAxis, YAxis, usePlotArea, useXAxisInverseScale,
} from "recharts";
import { isoDay, usd, usdCompact } from "@/lib/format";
import type { ScorecardPool } from "./types";

// Each series differs in colour, weight and dash, so none relies on colour alone.
// Copper 7.3:1, sage 7.1:1 and rose 6.7:1 against the ivory plate.
export const series = [
  { key: "agent", label: "Ranger agent", short: "Agent", color: "#7a421a", width: 2.5, dash: undefined },
  { key: "hold", label: "50/50 hold", short: "50/50 hold", color: "#3e5938", width: 1.75, dash: "4 3" },
  { key: "staticRange", label: "Static ±10% range", short: "Static ±10%", color: "#8f3b36", width: 1.6, dash: "8 4" },
] as const;

type Point = ScorecardPool["equityCurve"][number];

const AXIS_TEXT = "#4d4330"; // muted ink: 8.9:1 on the ivory plate.
// Rules and the cursor guide: #7d643c is 5.1:1 and #6f5836 is 6.1:1 on the ivory plate.
const RULE = "#7d643c";
const CURSOR = "#6f5836";
const PAPER = "#faf4e6";
const monthDay = (ts: number) => new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const stamp = (ts: number) => `${isoDay(ts)} ${new Date(ts * 1000).toISOString().slice(11, 16)} UTC`;

function Swatch({ color, dash, width }: { color: string; dash?: string; width: number }) {
  return (
    <svg width="22" height="6" aria-hidden className="shrink-0">
      <line x1="0" y1="3" x2="22" y2="3" stroke={color} strokeWidth={width} strokeDasharray={dash} />
    </svg>
  );
}

/** Index of the point nearest a timestamp; points are sorted by time. */
function nearest(points: Point[], ts: number) {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].ts < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && ts - points[lo - 1].ts < points[lo].ts - ts ? lo - 1 : lo;
}

/**
 * A transparent sheet over the plot area that turns mouse, pen and touch positions into a point index. Horizontal
 * drags scrub; vertical drags still scroll the page.
 */
function PointerLayer({ points, onIndex, onLeave }: { points: Point[]; onIndex: (index: number) => void; onLeave: () => void }) {
  const plot = usePlotArea();
  const invert = useXAxisInverseScale();
  if (!plot || !invert) return null;

  function track(event: PointerEvent<SVGRectElement>) {
    const svg = event.currentTarget.ownerSVGElement;
    if (!svg || !invert) return;
    const x = event.clientX - svg.getBoundingClientRect().left;
    const ts = Number(invert(x));
    if (Number.isFinite(ts)) onIndex(nearest(points, ts));
  }

  return (
    <rect
      x={plot.x}
      y={plot.y}
      width={plot.width}
      height={plot.height}
      fill="transparent"
      style={{ touchAction: "pan-y", cursor: "crosshair" }}
      onPointerDown={(event) => {
        if (event.pointerType !== "mouse") event.currentTarget.setPointerCapture(event.pointerId);
        track(event);
      }}
      onPointerMove={track}
      onPointerLeave={(event) => { if (event.pointerType === "mouse") onLeave(); }}
    />
  );
}

/**
 * Equity curves on an engraved parchment plate. One readout above the plot shows the final values by default and
 * follows the pointer, a touch drag, or the keyboard (←/→, Shift for ten-fold steps, Home/End) once the chart has
 * focus. The last deliberate input owns the cursor: moving the pointer takes it back from the keys at once, and an
 * arrow key takes it from the pointer without a blur. The chart is a single tab stop.
 */
export function EquityChart({ points, start, controls, footnote }: {
  points: Point[];
  start: number;
  controls?: ReactNode;
  footnote?: ReactNode;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const lastIndex = points.length - 1;
  const at = index === null ? lastIndex : Math.min(index, lastIndex);
  const point = points[at];
  const step = Math.max(1, Math.round(points.length / 120));
  const marked = index !== null;
  const first = points[0];
  // First and last dates are always labelled; two evenly spaced dates sit between them.
  const span = points[lastIndex].ts - first.ts;
  const ticks = [0, 1 / 3, 2 / 3, 1].map((f) => first.ts + f * span);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowLeft: -(event.shiftKey ? step * 10 : step),
      ArrowRight: event.shiftKey ? step * 10 : step,
    };
    let next: number | null = null;
    if (event.key in moves) next = Math.max(0, Math.min(lastIndex, at + moves[event.key]));
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = lastIndex;
    if (next === null) return;
    event.preventDefault();
    setKeyboard(true);
    setIndex(next);
  }

  return (
    <div className="plate-framed px-4 pt-4 pb-4 sm:px-7 sm:pt-6 sm:pb-5">
      <div className="relative flex flex-col gap-3 sm:gap-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          {controls}
          <div className="flex flex-col gap-1.5 lg:items-end">
            {/* On a phone the x-axis already spans the dates, so this line moves below the plot (see the stamp there). */}
            <span className="num flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-ink-soft max-sm:hidden">
              <span className="font-semibold text-ink">{monthDay(first.ts)} – {monthDay(points[lastIndex].ts)}</span>
              <span aria-hidden className="text-muted">·</span>
              <span className="font-mono text-[12.5px] text-muted">{marked ? stamp(point.ts) : `Final ${stamp(point.ts)}`}</span>
              <span aria-hidden className="text-muted">·</span>
              <span className="inline-flex items-center gap-1.5">
                <Swatch color={RULE} dash="5 4" width={1} />
                {usd(start, { whole: true })} start
              </span>
            </span>
            <ul className="m-0 grid list-none grid-cols-3 gap-x-3 gap-y-1 p-0 text-[14px] sm:flex sm:flex-wrap sm:gap-x-6" aria-label="Legend with values at the marked hour">
              {series.map((s) => (
                <li key={s.key} className="flex min-w-0 flex-col gap-0.5 text-ink-soft sm:flex-row sm:items-center sm:gap-2.5">
                  <span className="flex items-center gap-2">
                    <Swatch color={s.color} dash={s.dash} width={s.width} />
                    <span className="sm:hidden">{s.short}</span>
                    <span className="max-sm:hidden">{s.label}</span>
                  </span>
                  <span className="num font-serif font-medium text-ink">{usd(point[s.key])}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div
          tabIndex={0}
          role="group"
          aria-roledescription="chart"
          aria-label="Equity over time. Use the left and right arrow keys to move through the hours, Shift for larger steps, Home and End for the ends."
          onKeyDown={onKeyDown}
          onBlur={() => { setKeyboard(false); setIndex(null); }}
          onPointerDown={() => setKeyboard(false)}
          className="h-[236px] w-full rounded-[4px] select-none focus-visible:outline-offset-4 sm:h-[320px]"
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 10, right: 22, bottom: 2, left: 0 }} accessibilityLayer={false}>
              <CartesianGrid vertical={false} stroke="rgba(140,114,72,0.22)" />
              <XAxis
                dataKey="ts"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={monthDay}
                ticks={ticks}
                interval={0}
                tick={{ fill: AXIS_TEXT, fontSize: 12 }}
                axisLine={{ stroke: RULE }}
                tickLine={false}
                tickMargin={10}
                // Keeps the first date clear of the lowest dollar label in the gutter.
                padding={{ left: 22, right: 8 }}
              />
              <YAxis
                width={54}
                tickFormatter={(value: number) => usdCompact(value)}
                tick={{ fill: AXIS_TEXT, fontSize: 12 }}
                tickMargin={6}
                tickCount={5}
                axisLine={false}
                tickLine={false}
                domain={["auto", "auto"]}
              />
              <ReferenceLine
                y={start}
                stroke={RULE}
                strokeDasharray="5 4"
              />
              {marked && <ReferenceLine x={point.ts} stroke={CURSOR} strokeWidth={1} />}
              {series.map((s) => (
                <Line
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  type="linear"
                  stroke={s.color}
                  strokeWidth={s.width}
                  strokeDasharray={s.dash}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
              ))}
              {series.map((s) => (
                <ReferenceDot
                  key={`${s.key}-mark`}
                  x={point.ts}
                  y={point[s.key]}
                  r={marked ? 4 : 3}
                  fill={s.color}
                  stroke={PAPER}
                  strokeWidth={2}
                />
              ))}
              <PointerLayer
                points={points}
                onIndex={(next) => { setKeyboard(false); setIndex(next); }}
                onLeave={() => { if (!keyboard) setIndex(null); }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
        {/* Below the plot on a phone, so scrubbing never shifts the chart under the finger. */}
        <p className="num m-0 -mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-ink-soft sm:hidden">
          <span className="font-mono text-[12.5px] text-muted">{marked ? stamp(point.ts) : `Final ${stamp(point.ts)}`}</span>
          <span aria-hidden className="text-muted">·</span>
          <span className="inline-flex items-center gap-1.5">
            <Swatch color={RULE} dash="5 4" width={1} />
            {usd(start, { whole: true })} start
          </span>
        </p>
        {/* Keyboard moves are announced; pointer moves are not, so a hover never floods a screen reader. */}
        <p className="sr-only" aria-live="polite">
          {keyboard && marked ? `${stamp(point.ts)}. ${series.map((s) => `${s.label} ${usd(point[s.key])}`).join(", ")}.` : ""}
        </p>
        {footnote}
      </div>
    </div>
  );
}
