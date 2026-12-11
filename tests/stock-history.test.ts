import { expect, it } from "vitest";
import type { EquityRefBar } from "../src/lib/types";
import { sessionCloses, stockHistory } from "../src/server/stock-history";

it("uses completed sessions and ignores extended, missing and partial closes", () => {
  function bar(time: string, close: number, session: EquityRefBar["session"] = "regular"): EquityRefBar {
    return { ts: Date.parse(time) / 1000, session, close, low: close, high: close, open: close };
  }
  expect(sessionCloses([
    bar("2026-12-04T20:30Z", 10),
    bar("2026-12-04T21:00Z", 888, "post"),
    bar("2026-12-07T19:30Z", 777),
    bar("2026-12-08T20:30Z", 11),
    bar("2026-12-09T20:30Z", 999),
  ], "2026-12-09T20:50Z")).toEqual({ date: "2026-12-08", prices: [10, 11] });
});

it("shows one 30-session series per underlying equity in the v1 snapshot", () => {
  const history = stockHistory();
  expect(history.map(h => h.symbol)).toEqual(["NVDAx", "TSLAx", "AMZNx", "CRCLx"]);
  for (const series of history) {
    expect(series.date).toBe("2026-12-09");
    expect(series.prices).toHaveLength(30);
  }
});
