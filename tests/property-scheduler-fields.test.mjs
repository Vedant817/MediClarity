// Property tests for the scheduler's booking fields, from the fixed bugs
// "validate booking proposals" (c51e087) and "never confirm without a
// payload" (f8265eb, 31f273b).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  extractSchedulerTaggedJson,
  guardUnverifiedBookingClaim,
  normalizeSchedulerGlyphs,
  stripSchedulerMetadata,
} from "../src/lib/scheduler-context.ts";

const TAG_WORDS = fc.constantFrom(
  "BOOKING_READY",
  "SUGGESTED_DOCTORS",
  "RESCHEDULE_READY",
  "AVAILABLE_SLOTS",
);
const FRAGMENTS = fc.constantFrom(
  "booked",
  "confirmed",
  "scheduled successfully",
  "Your appointment is booked",
  "{",
  "}",
  "[",
  "]",
  '{"providerId":"provider-one"}',
  '{"date":"2026-01-05","time":"09:00"}',
  "Dr. Asha Verma",
  "2026-01-05",
  "\n",
  " ",
);
const message = fc
  .array(fc.oneof(TAG_WORDS, FRAGMENTS), { maxLength: 14 })
  .map((parts) => parts.join(" "));

test("a booking claim survives only with a marker that was already there", () => {
  fc.assert(
    fc.property(message, (input) => {
      const output = guardUnverifiedBookingClaim(input);
      assert.equal(typeof output, "string");
      if (output === input) return;
      if (output.includes("BOOKING_READY")) {
        assert.ok(input.includes("BOOKING_READY"), "the guard cannot invent a marker");
        return;
      }
      // Otherwise it is the explicit not-booked refusal.
      assert.match(output, /has not been booked yet/i);
    }),
    { numRuns: 400 },
  );
});

test("tagged JSON extraction never throws and returns only JSON", () => {
  fc.assert(
    fc.property(message, TAG_WORDS, (input, tag) => {
      const result = extractSchedulerTaggedJson(input, tag);
      assert.ok(result === null || typeof result === "object");
    }),
    { numRuns: 400 },
  );
});

test("metadata stripping is idempotent and never throws", () => {
  fc.assert(
    fc.property(message, (input) => {
      const once = stripSchedulerMetadata(input);
      assert.equal(stripSchedulerMetadata(once), once);
    }),
    { numRuns: 400 },
  );
});

test("glyph normalization is idempotent and only maps unicode to ASCII", () => {
  fc.assert(
    fc.property(message, (input) => {
      const once = normalizeSchedulerGlyphs(input);
      assert.equal(normalizeSchedulerGlyphs(once), once);
      assert.ok(!/[\u2010-\u2015\u2212\u00A0\u202F\u2007]/.test(once));
    }),
    { numRuns: 400 },
  );
});
