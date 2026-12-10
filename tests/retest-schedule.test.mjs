// P6 T6.4 -- retest scheduling: IST days, month-end clamping, quiet hours.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addMonthsClamped,
  bundleById,
  daysBetween,
  isCalendarDay,
  isRetestDue,
  istClock,
  istDay,
  nextRetestDay,
  RETEST_BUNDLES,
  RETEST_INTERVALS,
  sendWindow,
} from "../src/lib/retest-schedule.ts";
import { CHRONIC_BUNDLES } from "../src/lib/trend-series.ts";

test("calendar days are validated strictly", () => {
  assert.equal(isCalendarDay("2026-01-31"), true);
  assert.equal(isCalendarDay("2026-02-30"), false);
  assert.equal(isCalendarDay("2026-1-3"), false);
  assert.equal(isCalendarDay(20260131), false);
});

test("IST is the day of the shifted instant", () => {
  // 20:00 UTC is 01:30 the next day in IST.
  assert.equal(istDay(new Date("2026-01-01T20:00:00.000Z")), "2026-01-02");
  assert.equal(istDay(new Date("2026-01-01T18:29:59.000Z")), "2026-01-01");
  assert.deepEqual(istClock(new Date("2026-01-01T03:45:00.000Z")), {
    day: "2026-01-01",
    hour: 9,
    minute: 15,
  });
});

test("month arithmetic clamps to the target month's last day", () => {
  assert.equal(addMonthsClamped("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonthsClamped("2024-01-31", 1), "2024-02-29");
  assert.equal(addMonthsClamped("2026-11-30", 3), "2027-02-28");
  assert.equal(addMonthsClamped("2026-01-15", 12), "2027-01-15");
  assert.equal(addMonthsClamped("2026-03-31", 6), "2026-09-30");
  assert.equal(addMonthsClamped("2026-01-31", 0), "2026-01-31");
  assert.throws(() => addMonthsClamped("31/01/2026", 1));
  assert.throws(() => addMonthsClamped("2026-01-31", 1.5));
});

test("day distances are exact calendar days", () => {
  assert.equal(daysBetween("2026-01-01", "2026-01-31"), 30);
  assert.equal(daysBetween("2026-01-31", "2026-01-01"), -30);
  assert.equal(daysBetween("2024-02-28", "2024-03-01"), 2);
  assert.throws(() => daysBetween("2026-01-01", "nope"));
});

test("due only on or after the due day, in IST", () => {
  const now = new Date("2026-04-01T10:00:00.000Z");
  assert.equal(isRetestDue("2026-04-01", now), true);
  assert.equal(isRetestDue("2026-03-31", now), true);
  assert.equal(isRetestDue("2026-04-02", now), false);
  assert.equal(isRetestDue("not-a-day", now), false);
  // 20:00 UTC on Mar 31 is already Apr 1 in IST.
  assert.equal(isRetestDue("2026-04-01", new Date("2026-03-31T20:00:00.000Z")), true);
  assert.equal(nextRetestDay("2026-01-31", 3), "2026-04-30");
});

test("the send window is 09:00-21:00 IST", () => {
  const allowed = sendWindow(new Date("2026-01-01T05:00:00.000Z")); // 10:30 IST
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.nextAllowedAt, null);

  const tooEarly = sendWindow(new Date("2026-01-01T02:00:00.000Z")); // 07:30 IST
  assert.equal(tooEarly.allowed, false);
  assert.equal(tooEarly.nextAllowedAt.toISOString(), "2026-01-01T03:30:00.000Z"); // 09:00 IST

  const tooLate = sendWindow(new Date("2026-01-01T16:00:00.000Z")); // 21:30 IST
  assert.equal(tooLate.allowed, false);
  assert.equal(tooLate.nextAllowedAt.toISOString(), "2026-01-02T03:30:00.000Z");

  // Exactly 21:00 IST closes the window; exactly 09:00 opens it.
  assert.equal(sendWindow(new Date("2026-01-01T15:30:00.000Z")).allowed, false);
  assert.equal(sendWindow(new Date("2026-01-01T03:30:00.000Z")).allowed, true);
});

test("interval presets are 3/6/12 months and bundles are known", () => {
  assert.deepEqual([...RETEST_INTERVALS], [3, 6, 12]);
  for (const bundle of RETEST_BUNDLES) {
    assert.ok(bundle.analytes.length > 0, bundle.id);
    assert.ok(!/diagnos|advice|dose/i.test(bundle.label), bundle.label);
    assert.equal(bundleById(bundle.id)?.label, bundle.label);
  }
  assert.equal(bundleById("nope"), null);
  // The reminders and the trends panel describe the same chronic bundles.
  assert.deepEqual(
    RETEST_BUNDLES.map((bundle) => bundle.id).sort(),
    CHRONIC_BUNDLES.map((bundle) => bundle.id).sort(),
  );
});
