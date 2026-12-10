"use client";

import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from "recharts";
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

const monthDay = (ts: number) => new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function ChartTip({ active, payload, label }: TooltipContentProps) {
  if (!active || !payload?.length) return null;
  const point = payload[0].payload as Point;
  return (
    <div className="num min-w-[200px] rounded-[12px] bg-raised px-3.5 py-3 text-[13px] shadow-[inset_0_0_0_1px_var(--color-line-strong)]">
      <div className="mb-2 font-mono text-[12px] text-muted">{isoDay(Number(label))}</div>
      {series.map((s) => (
        <div key={s.key} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-2 text-ink-soft">
            <svg width="14" height="4" aria-hidden><line x1="0" y1="2" x2="14" y2="2" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} /></svg>
            {s.label}
          </span>
          <span className="text-ink">{usd(point[s.key])}</span>
        </div>
      ))}
    </div>
  );
}

export function EquityChart({ points, start }: { points: Point[]; start: number }) {
  return (
    <div className="h-[280px] w-full sm:h-[320px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="rgba(112,115,147,0.22)" />
          <XAxis
            dataKey="ts"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={monthDay}
            tick={{ fill: "#9294ab", fontSize: 12 }}
            axisLine={{ stroke: "rgba(112,115,147,0.36)" }}
            tickLine={false}
            minTickGap={36}
          />
          <YAxis
            width={56}
            tickFormatter={(value: number) => usdCompact(value)}
            tick={{ fill: "#9294ab", fontSize: 12 }}
            axisLine={false}
            tickLine={false}
            domain={["auto", "auto"]}
          />
          <ReferenceLine y={start} stroke="rgba(175,178,206,0.5)" strokeDasharray="2 4" />
          <Tooltip content={ChartTip} cursor={{ stroke: "rgba(237,237,243,0.35)", strokeWidth: 1 }} />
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
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
