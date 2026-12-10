// Property tests for the scheduler's extraction and relative-date handling,
// from the fixed bugs "strip leaked doctor JSON, format slots, resolve
// tomorrow" (80ef247) and "keep doctor pick, slots and reschedule confirms
// usable" (31f273b).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  doctorDisplayName,
  extractSuggestedDoctors,
  replaceRelativeSchedulerDates,
  resolveRelativeBookingDate,
  stripFormattedSlotBlocks,
} from "../src/lib/scheduler-context.ts";
import { addIsoDays, isCanonicalAppointmentDate } from "../src/lib/appointment-slot.ts";

const day = fc
  .date({ noInvalidDate: true, min: new Date("2026-01-01"), max: new Date("2027-01-01") })
  .map((date) => date.toISOString().slice(0, 10));
const text = fc.string({ maxLength: 120 });
const words = fc
  .array(
    fc.constantFrom("today", "tomorrow", "TODAY", "Tomorrow", "appointment", "please", "09:00"),
    {
      maxLength: 8,
    },
  )
  .map((parts) => parts.join(" "));

test("a relative day resolves deterministically and never invents one", () => {
  fc.assert(
    fc.property(day, day, words, (currentDate, proposedDate, userText) => {
      const resolved = resolveRelativeBookingDate(userText, proposedDate, currentDate);
      assert.ok(isCanonicalAppointmentDate(resolved));
      assert.equal(resolveRelativeBookingDate(userText, proposedDate, currentDate), resolved);
      const lower = userText.toLowerCase();
      const hasTomorrow = /\btomorrow\b/.test(lower);
      const hasToday = /\btoday\b/.test(lower);
      if (hasTomorrow && !hasToday) assert.equal(resolved, addIsoDays(currentDate, 1));
      if (hasToday && !hasTomorrow) assert.equal(resolved, currentDate);
      if (!hasTomorrow && !hasToday) assert.equal(resolved, proposedDate);
      if (hasTomorrow && hasToday) assert.equal(resolved, proposedDate);
    }),
    { numRuns: 200 },
  );
});

test("date replacement is complete and idempotent", () => {
  fc.assert(
    fc.property(text, day, (message, currentDate) => {
      const replaced = replaceRelativeSchedulerDates(message, currentDate);
      const again = replaceRelativeSchedulerDates(replaced, currentDate);
      assert.equal(again, replaced, "idempotent");
      if (!/\b(today|tomorrow)\b/i.test(message)) assert.equal(replaced, message);
      assert.doesNotMatch(replaced, /\b(today|tomorrow)\b/i);
    }),
    { numRuns: 200 },
  );
});

test("a display name is idempotent and never stacks a title", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 60 }), (name) => {
      const once = doctorDisplayName(name);
      assert.equal(doctorDisplayName(once), once);
      assert.ok(!/^Dr\.\s*Dr\./i.test(once), once);
      if (once) assert.ok(!/^dr\.?\s/i.test(once.replace(/^Dr\.\s*/, "")), once);
    }),
    { numRuns: 300 },
  );
});

test("slot stripping is idempotent and never throws", () => {
  fc.assert(
    fc.property(text, (message) => {
      const once = stripFormattedSlotBlocks(message);
      assert.equal(stripFormattedSlotBlocks(once), once);
    }),
    { numRuns: 300 },
  );
});

test("doctor extraction returns only complete doctors, and never throws", () => {
  const doctor = fc.record({
    id: fc.constantFrom("provider-one", "provider-two"),
    name: fc.constantFrom("Dr. Asha Verma", "Dr. Ravi Kumar"),
    specialty: fc.constantFrom("General physician", "Cardiologist"),
  });
  fc.assert(
    fc.property(fc.array(doctor, { maxLength: 3 }), text, (doctors, noise) => {
      const message = `${noise} SUGGESTED_DOCTORS ${JSON.stringify(doctors)} ${noise}`;
      const extracted = extractSuggestedDoctors(message);
      assert.equal(extracted.length, doctors.length);
      for (const [index, item] of extracted.entries()) {
        assert.equal(item.id, doctors[index].id);
        assert.equal(item.name, doctors[index].name);
        assert.equal(item.specialty, doctors[index].specialty);
      }
      for (const item of extracted) {
        assert.equal(typeof item.id, "string");
        assert.equal(typeof item.name, "string");
        assert.equal(typeof item.specialty, "string");
      }
      // Arbitrary text without a payload yields no invented doctor.
      assert.deepEqual(extractSuggestedDoctors(noise), []);
    }),
    { numRuns: 100 },
  );
});
