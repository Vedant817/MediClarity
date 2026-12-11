// Property tests for appointment slots, from the fixed bugs "hide slots that
// have already passed" (e1b3c83), "jump to the next clinic day" (7c4852a) and
// the timezone handling (L-24).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  addIsoDays,
  appointmentDateInTimeZone,
  isAppointmentSlotPast,
  isCanonicalAppointmentDate,
  isCanonicalAppointmentTime,
  normalizeAppointmentTime,
} from "../src/lib/appointment-slot.ts";
import { dayInTimeZone } from "../src/lib/trend-series.ts";

const instant = fc.date({
  noInvalidDate: true,
  min: new Date("2000-01-01"),
  max: new Date("2040-01-01"),
});
const validDay = fc
  .date({ noInvalidDate: true, min: new Date("2000-01-01"), max: new Date("2040-01-01") })
  .map((date) => date.toISOString().slice(0, 10));

test("the two independent IST implementations agree on every instant", () => {
  fc.assert(
    fc.property(instant, (date) => {
      assert.equal(appointmentDateInTimeZone(date, "Asia/Kolkata"), dayInTimeZone(date));
    }),
    { numRuns: 300 },
  );
});

test("adding days is reversible and monotonic", () => {
  fc.assert(
    fc.property(validDay, fc.integer({ min: -400, max: 400 }), (day, offset) => {
      const moved = addIsoDays(day, offset);
      assert.ok(isCanonicalAppointmentDate(moved));
      assert.equal(addIsoDays(moved, -offset), day);
      if (offset > 0) assert.ok(moved >= day);
      if (offset < 0) assert.ok(moved <= day);
    }),
    { numRuns: 200 },
  );
});

test("a past slot stays past as time moves forward", () => {
  fc.assert(
    fc.property(instant, fc.nat({ max: 86_400_000 * 30 }), (now, later) => {
      const date = appointmentDateInTimeZone(now);
      const time = "12:00";
      if (!isAppointmentSlotPast(date, time, now)) return;
      assert.ok(isAppointmentSlotPast(date, time, new Date(now.getTime() + later)));
    }),
    { numRuns: 150 },
  );
});

test("a slot on a future day is never past, a slot on a past day always is", () => {
  fc.assert(
    fc.property(instant, fc.integer({ min: 1, max: 300 }), (now, days) => {
      const today = appointmentDateInTimeZone(now);
      const future = addIsoDays(today, days);
      const past = addIsoDays(today, -days);
      assert.equal(isAppointmentSlotPast(future, "00:00", now), false);
      assert.equal(isAppointmentSlotPast(past, "23:59", now), true);
    }),
    { numRuns: 100 },
  );
});

test("time normalization is idempotent and canonical only for real times", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 20 }), (value) => {
      const once = normalizeAppointmentTime(value);
      assert.equal(normalizeAppointmentTime(once), once);
      if (isCanonicalAppointmentTime(once)) {
        assert.match(once, /^\d{2}:\d{2}$/);
        const [hours, minutes] = once.split(":").map(Number);
        assert.ok(hours >= 0 && hours < 24 && minutes >= 0 && minutes < 60);
      }
    }),
    { numRuns: 300 },
  );
});

test("firstOpenDate returns the earliest open day or null, and never a closed day", async () => {
  const { firstOpenDate, configuredSlotsOnDate, normalizeClinicSchedule } =
    await import("../src/lib/clinic-hours.ts");
  const { normalizeAppointmentTime } = await import("../src/lib/appointment-slot.ts");

  const schedule = fc
    .array(
      fc.record({
        weekday: fc.integer({ min: 0, max: 6 }),
        slots: fc.uniqueArray(fc.constantFrom("09:00", "10:00", "11:00"), { maxLength: 3 }),
      }),
      { maxLength: 4 },
    )
    .map(normalizeClinicSchedule);
  const start = validDay;
  const booked = fc.dictionary(
    fc.constant("2026-01-05"),
    fc.array(fc.constantFrom("09:00", "10:00"), { maxLength: 2 }),
  );
  const now = fc.date({
    noInvalidDate: true,
    min: new Date("2026-01-01"),
    max: new Date("2026-02-01"),
  });
  const days = fc.integer({ min: 1, max: 20 });

  fc.assert(
    fc.property(schedule, start, booked, now, days, (clinic, from, bookedMap, at, span) => {
      const result = firstOpenDate(clinic, from, new Map(Object.entries(bookedMap)), span, at);
      const openOn = (date) => {
        const taken = new Set((bookedMap[date] ?? []).map(normalizeAppointmentTime));
        return configuredSlotsOnDate(clinic, date).some(
          (time) => !taken.has(time) && !isAppointmentSlotPast(date, time, at),
        );
      };
      if (result === null) {
        for (let offset = 0; offset < span; offset += 1) {
          assert.equal(openOn(addIsoDays(from, offset)), false, `missed open day at +${offset}`);
        }
        return;
      }
      assert.equal(openOn(result), true, "a returned day is genuinely open");
      // Minimality: nothing earlier in the window was open.
      for (let offset = 0; addIsoDays(from, offset) < result; offset += 1) {
        assert.equal(openOn(addIsoDays(from, offset)), false, `returned late: +${offset} was open`);
      }
    }),
    { numRuns: 100 },
  );
});
