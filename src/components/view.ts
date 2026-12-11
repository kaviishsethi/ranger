export const VIEWS = ["portfolio", "positions", "receipts", "scorecard"] as const;
export type View = (typeof VIEWS)[number];

export const tabNames = { portfolio: "explore", positions: "pools", receipts: "activity", scorecard: "backtests" } as const;

/** Keep existing bookmarks working alongside the public tab names. */
export function parseView(value: string | null | undefined): View {
  return VIEWS.find((view) => tabNames[view] === value || view === value) ?? "portfolio";
}
