import type { Position } from "./types";

type Range = Pick<Position, "status" | "lowerPrice" | "upperPrice" | "currentPrice">;

export function rangeState(p: Range) {
  if (p.status !== "active") return "none";
  if (p.lowerPrice === null || p.upperPrice === null || p.currentPrice === null) return "unpriced";
  return p.currentPrice >= p.lowerPrice && p.currentPrice <= p.upperPrice ? "in" : "out";
}

export function needsAttention(p: Range) {
  const state = rangeState(p);
  return p.status === "exited" || p.status === "blocked" || state === "out" || state === "unpriced";
}
