import { describe, expect, it } from "vitest";
import { needsAttention, rangeState } from "../src/components/position-summary";

describe("Pool status", () => {
  it("flags exits and blocked entries even without a range", () => {
    const empty = { lowerPrice: null, upperPrice: null, currentPrice: null };
    for (const status of ["exited", "blocked"] as const) expect(needsAttention({ ...empty, status })).toBe(true);
    for (const status of ["idle", "parked", "unchecked"] as const) expect(needsAttention({ ...empty, status })).toBe(false);
  });

  it("includes both edges and flags missing and out-of-range prices", () => {
    const range = { status: "active", lowerPrice: 4, upperPrice: 5 } as const;
    for (const currentPrice of [4, 5]) expect(rangeState({ ...range, currentPrice })).toBe("in");
    for (const currentPrice of [null, 3, 6]) expect(needsAttention({ ...range, currentPrice })).toBe(true);
    expect(rangeState({ ...range, currentPrice: null })).toBe("unpriced");
  });
});
