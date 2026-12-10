import { describe, expect, it } from "vitest";
import {
  getUsMarketSession,
  isUsRegularOpen,
  isWeekendGapWindow,
  minutesSinceRegularOpen,
  minutesUntilRegularClose,
} from "../src/lib/market-hours";

describe("US equity market hours", () => {
  it.each([
    ["2025-03-07T14:30:00Z", "2025-03-07T21:00:00.000Z", "EST"],
    ["2025-03-10T13:30:00Z", "2025-03-10T20:00:00.000Z", "EDT"],
    ["2025-10-31T13:30:00Z", "2025-10-31T20:00:00.000Z", "EDT"],
    ["2025-11-03T14:30:00Z", "2025-11-03T21:00:00.000Z", "EST"],
    ["2026-03-06T14:30:00Z", "2026-03-06T21:00:00.000Z", "EST"],
    ["2026-03-09T13:30:00Z", "2026-03-09T20:00:00.000Z", "EDT"],
    ["2026-10-30T13:30:00Z", "2026-10-30T20:00:00.000Z", "EDT"],
    ["2026-11-02T14:30:00Z", "2026-11-02T21:00:00.000Z", "EST"],
  ])("opens at 09:30 Eastern at %s", (timestamp, close, zone) => {
    const open = Date.parse(timestamp);
    expect(isUsRegularOpen(open - 1)).toBe(false);
    const state = getUsMarketSession(open);
    expect(state).toMatchObject({
      session: "regular",
      isOpen: true,
      minutesUntilClose: 390,
      minutesSinceOpen: 0,
      nextCloseIso: close,
    });
    expect(state.etLabel).toContain(zone);
  });

  it("resolves the Monday session across both clock changes", () => {
    const spring = getUsMarketSession(Date.parse("2026-03-06T21:00:00Z"));
    const autumn = getUsMarketSession(Date.parse("2026-10-30T20:00:00Z"));
    expect(spring.nextOpenIso).toBe("2026-03-09T13:30:00.000Z");
    expect(autumn.nextOpenIso).toBe("2026-11-02T14:30:00.000Z");
  });

  it("marks the weekend gap from Friday's regular close to Monday's regular open", () => {
    const fridayPreClose = Date.parse("2025-08-15T19:30:00Z");
    const fridayClose = Date.parse("2025-08-15T20:00:00Z");
    const fridayPost = Date.parse("2025-08-15T20:05:00Z");
    const sunday = Date.parse("2025-08-17T23:00:00Z");
    const mondayOpen = Date.parse("2025-08-18T13:30:00Z");

    expect(minutesUntilRegularClose(fridayPreClose)).toBe(30);
    expect(minutesSinceRegularOpen(fridayPreClose)).toBe(360);
    expect(isWeekendGapWindow(fridayPreClose)).toBe(false);
    expect(isWeekendGapWindow(fridayClose)).toBe(true);
    expect(getUsMarketSession(fridayPost)).toMatchObject({
      session: "post",
      isOpen: false,
      minutesUntilClose: null,
      minutesSinceOpen: null,
      nextOpenIso: "2025-08-18T13:30:00.000Z",
    });
    expect(getUsMarketSession(sunday).session).toBe("closed_weekend");
    expect(isWeekendGapWindow(sunday)).toBe(true);
    expect(isWeekendGapWindow(mondayOpen - 1)).toBe(true);
    expect(isUsRegularOpen(mondayOpen)).toBe(true);
    expect(isWeekendGapWindow(mondayOpen)).toBe(false);
  });

  it.each([
    "2025-01-09T15:00:00Z",
    "2025-11-27T15:00:00Z",
    "2026-07-03T14:00:00Z",
    "2026-11-26T15:00:00Z",
    "2026-12-25T15:00:00Z",
  ])("classifies all hours of a market holiday at %s", (timestamp) => {
    const ts = Date.parse(timestamp);
    expect(getUsMarketSession(ts)).toMatchObject({ session: "closed_holiday", isOpen: false });
  });

  it("extends the weekend gap across Friday and Monday exchange holidays", () => {
    expect(isWeekendGapWindow(Date.parse("2025-04-17T19:59:59Z"))).toBe(false);
    expect(isWeekendGapWindow(Date.parse("2025-04-17T20:00:00Z"))).toBe(true);
    expect(isWeekendGapWindow(Date.parse("2025-04-18T14:00:00Z"))).toBe(true);
    expect(isWeekendGapWindow(Date.parse("2026-09-07T14:00:00Z"))).toBe(true);
    expect(getUsMarketSession(Date.parse("2026-09-07T14:00:00Z")).nextOpenIso)
      .toBe("2026-09-08T13:30:00.000Z");
    expect(isWeekendGapWindow(Date.parse("2025-01-09T15:00:00Z"))).toBe(false);
  });

  it.each([
    ["2025-07-03T17:00:00Z", "2025-07-03T21:00:00Z"],
    ["2025-11-28T18:00:00Z", "2025-11-28T22:00:00Z"],
    ["2025-12-24T18:00:00Z", "2025-12-24T22:00:00Z"],
    ["2026-11-27T18:00:00Z", "2026-11-27T22:00:00Z"],
    ["2026-12-24T18:00:00Z", "2026-12-24T22:00:00Z"],
  ])("ends the regular session at 13:00 Eastern at %s", (close, postClose) => {
    const ts = Date.parse(close);
    expect(getUsMarketSession(ts - 1)).toMatchObject({
      session: "regular", isOpen: true, minutesUntilClose: 1, nextCloseIso: new Date(ts).toISOString(),
    });
    expect(getUsMarketSession(ts)).toMatchObject({ session: "post", isOpen: false });
    expect(getUsMarketSession(Date.parse(postClose)).session).toBe("closed_overnight");
  });

  it("switches sessions at 04:00 and 20:00 ET", () => {
    expect(getUsMarketSession(Date.parse("2026-06-09T07:59:59Z")).session).toBe("closed_overnight");
    expect(getUsMarketSession(Date.parse("2026-06-09T08:00:00Z")).session).toBe("pre");
    expect(getUsMarketSession(Date.parse("2026-06-10T00:00:00Z")).session).toBe("closed_overnight");
  });
});
