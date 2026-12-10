export const VIEWS = ["positions", "receipts", "scorecard"] as const;
export type View = (typeof VIEWS)[number];

/** A `?tab=` value, validated; anything unknown falls back to Positions. */
export function parseView(value: string | null | undefined): View {
  return VIEWS.find((view) => view === value) ?? "positions";
}
