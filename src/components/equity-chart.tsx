"use client";

import clsx from "clsx";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import {
  CartesianGrid, Line, LineChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps,
} from "recharts";
import { isoDay, usd, usdCompact } from "@/lib/format";
import type { ScorecardPool } from "./types";

// Validated with the dataviz palette checker on the #2b2c3c panel (lightness band, chroma floor, CVD ΔE ≥ 12.6).
// Static range also wears a dash so it never relies on colour alone.
export const series = [
  { key: "agent", label: "Stillwatch agent", color: "#cc8a1e", dash: undefined },
  { key: "hold", label: "50/50 hold", color: "#7d97e6", dash: undefined },
  { key: "staticRange", label: "Static ±10% range", color: "#2fa58e", dash: "6 4" },
] as const;

type Point = ScorecardPool["equityCurve"][number];

const AXIS_TEXT = "#a7a9be"; // --color-muted: 5.9:1 on the panel.
const monthDay = (ts: number) => new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const stamp = (ts: number) => `${isoDay(ts)} ${new Date(ts * 1000).toISOString().slice(11, 16)} UTC`;

function Swatch({ color, dash, width = 16 }: { color: string; dash?: string; width?: number }) {
  return <svg width={width} height="4" aria-hidden><line x1="0" y1="2" x2={width} y2="2" stroke={color} strokeWidth="2" strokeDasharray={dash} /></svg>;
}

function ChartTip({ active, payload }: TooltipContentProps) {
  if (!active || !payload?.length) return null;
  const point = payload[0].payload as Point;
  return (
    <div className="num min-w-[200px] rounded-[8px] bg-raised px-3.5 py-3 text-[13px] shadow-[inset_0_0_0_1px_var(--color-line-strong),0_12px_32px_-12px_rgba(0,0,0,0.6)]">
      <div className="mb-2 text-[12.5px] text-muted">{stamp(point.ts)}</div>
      {series.map((s) => (
        <div key={s.key} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-2 text-ink-soft"><Swatch color={s.color} dash={s.dash} width={14} />{s.label}</span>
          <span className="text-ink">{usd(point[s.key])}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Equity curves with a live readout. The readout shows the final values by default, follows the pointer, and can be
 * scrubbed from the keyboard (←/→, Shift for larger steps, Home/End) once the chart has focus.
 */
export function EquityChart({ points, start, controls }: { points: Point[]; start: number; controls?: ReactNode }) {
  const [index, setIndex] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const lastIndex = points.length - 1;
  const at = index === null ? lastIndex : Math.min(index, lastIndex);
  const point = points[at];
  const last = points[lastIndex];
  const step = Math.max(1, Math.round(points.length / 120));

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowLeft: -(event.shiftKey ? step * 10 : step),
      ArrowRight: event.shiftKey ? step * 10 : step,
    };
    if (event.key in moves) {
      event.preventDefault();
      setKeyboard(true);
      setIndex(Math.max(0, Math.min(lastIndex, at + moves[event.key])));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setKeyboard(true);
      setIndex(event.key === "Home" ? 0 : lastIndex);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {controls}
        <div className="flex flex-col gap-1 sm:items-end" aria-live={keyboard ? "polite" : undefined}>
          <span className="num text-[12.5px] text-muted">{at === lastIndex && index === null ? `Final · ${stamp(point.ts)}` : stamp(point.ts)}</span>
          <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-[13px]" aria-label="Legend with values at the marked hour">
            {series.map((s) => (
              <li key={s.key} className="flex items-center gap-2 text-ink-soft">
                <Swatch color={s.color} dash={s.dash} />
                {s.label}
                <span className="num text-ink">{usd(point[s.key])}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div
        tabIndex={0}
        role="group"
        aria-roledescription="chart"
        aria-label="Equity over time. Use the left and right arrow keys to move through the hours."
        onKeyDown={onKeyDown}
        onBlur={() => { setKeyboard(false); setIndex(null); }}
        className="h-[260px] w-full rounded-[8px] focus-visible:outline-offset-4 sm:h-[320px]"
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={points}
            margin={{ top: 12, right: 12, bottom: 4, left: 4 }}
            onMouseMove={(state) => {
              const hovered = Number(state.activeTooltipIndex);
              if (!keyboard && Number.isInteger(hovered)) setIndex(hovered);
            }}
            onMouseLeave={() => { if (!keyboard) setIndex(null); }}
          >
            <CartesianGrid vertical={false} stroke="rgba(112,115,147,0.22)" />
            <XAxis
              dataKey="ts"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tickFormatter={monthDay}
              tick={{ fill: AXIS_TEXT, fontSize: 12 }}
              axisLine={{ stroke: "rgba(112,115,147,0.36)" }}
              tickLine={false}
              tickMargin={10}
              minTickGap={56}
              // Keeps the first date clear of the lowest dollar label in the gutter.
              padding={{ left: 20, right: 8 }}
            />
            <YAxis
              width={60}
              tickFormatter={(value: number) => usdCompact(value)}
              tick={{ fill: AXIS_TEXT, fontSize: 12 }}
              tickMargin={6}
              tickCount={5}
              axisLine={false}
              tickLine={false}
              domain={["auto", "auto"]}
            />
            <ReferenceLine y={start} stroke="rgba(175,178,206,0.5)" strokeDasharray="2 4" />
            {keyboard && <ReferenceLine x={point.ts} stroke="rgba(237,237,243,0.5)" strokeWidth={1} />}
            {!keyboard && <Tooltip content={ChartTip} cursor={{ stroke: "rgba(237,237,243,0.35)", strokeWidth: 1 }} isAnimationActive={false} />}
            {series.map((s) => (
              <Line
                key={s.key}
                dataKey={s.key}
                name={s.label}
                type="linear"
                stroke={s.color}
                strokeWidth={2}
                strokeDasharray={s.dash}
                dot={false}
                activeDot={{ r: 4, stroke: "#2b2c3c", strokeWidth: 2 }}
                isAnimationActive={false}
              />
            ))}
            {series.map((s) => (
              <ReferenceDot
                key={`${s.key}-mark`}
                x={(keyboard ? point : last).ts}
                y={(keyboard ? point : last)[s.key]}
                r={keyboard ? 4 : 3}
                fill={s.color}
                stroke="#2b2c3c"
                strokeWidth={2}
                className={clsx(!keyboard && "opacity-90")}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
