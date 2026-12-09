import { describe, expect, it } from "vitest";

import { CANCEL_FAR_DAYS, farCancel } from "./far-cancel";

// 26/11/2026 22:14 UTC = 22:14 in Lisbon (winter): a Thursday, the real case's evening.
const THURSDAY_NIGHT = new Date(Date.UTC(2026, 10, 26, 22, 14));

describe("PAD-963 the far-cancel warning (attendance.confirm rule 33)", () => {
  it("[ATTENDANCE-CONFIRM-48] a class a week or more away needs the date warning", () => {
    expect(CANCEL_FAR_DAYS).toBe(7);
    expect(farCancel("2026-11-27", "09:00", "pt", THURSDAY_NIGHT)).toBeNull(); // tomorrow
    expect(farCancel("2026-12-02", "09:00", "pt", THURSDAY_NIGHT)).toBeNull(); // 6 days
    expect(farCancel("2026-12-03", "09:00", "pt", THURSDAY_NIGHT)?.days).toBe(7);
    expect(farCancel("2026-12-04", "09:00", "pt", THURSDAY_NIGHT)).toEqual({
      days: 8, weekday: "sexta-feira", date: "04/12", time: "09:00",
    });
    expect(farCancel("2026-12-04T09:00:00", "09:00:00", "en", THURSDAY_NIGHT)).toEqual({
      days: 8, weekday: "Friday", date: "04/12", time: "09:00",
    });
    // Across a month end: from Wednesday 25/11, Tuesday 01/12 is 6 days, Wednesday 02/12 is 7.
    const wednesday = new Date(Date.UTC(2026, 10, 25, 12, 0));
    expect(farCancel("2026-12-01", "18:00", "pt", wednesday)).toBeNull();
    expect(farCancel("2026-12-02", "18:00", "pt", wednesday)?.days).toBe(7);
    // The club's day, not UTC's: 23:30 UTC on 30/06 is already 01/07 in Lisbon (summer).
    expect(farCancel("2026-07-08", "10:00", "pt", new Date(Date.UTC(2026, 5, 30, 23, 30)))?.days).toBe(7);
    expect(farCancel(null, "10:00", "pt", THURSDAY_NIGHT)).toBeNull();
  });
});
