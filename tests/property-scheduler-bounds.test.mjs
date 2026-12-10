// Property tests for the scheduler's bounded context, from the fixed bug
// "scheduler report context is bounded" (and the provider/slot fixes).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  boundedSchedulerMessages,
  capProviderOpenings,
  compactSchedulerReports,
  matchProviderFromText,
} from "../src/lib/scheduler-context.ts";

const message = fc.record({
  role: fc.constantFrom("user", "assistant", "system"),
  content: fc.string({ maxLength: 300 }),
});
const report = fc.record({
  reportDate: fc.option(fc.constant("2026-01-05"), { nil: null }),
  sourceLab: fc.option(fc.constantFrom("Lab A", "Lab B"), { nil: null }),
  summary: fc.string({ maxLength: 2000 }),
});

test("the message window never exceeds its budget", () => {
  fc.assert(
    fc.property(
      fc.array(message, { maxLength: 20 }),
      fc.integer({ min: 1, max: 8 }),
      fc.integer({ min: 50, max: 2000 }),
      fc.integer({ min: 10, max: 300 }),
      (messages, maxMessages, maxChars, maxMessageChars) => {
        const bounded = boundedSchedulerMessages(messages, {
          maxMessages,
          maxChars,
          maxMessageChars,
        });
        assert.ok(bounded.length <= maxMessages);
        assert.ok(bounded.reduce((sum, item) => sum + item.content.length, 0) <= maxChars);
        for (const item of bounded) assert.ok(item.content.length <= maxMessageChars);

        // Roles stay an ordered subsequence of the input.
        let cursor = 0;
        for (const kept of bounded) {
          const index = messages.findIndex(
            (original, position) => position >= cursor && original.role === kept.role,
          );
          assert.ok(index >= cursor, "kept messages are an ordered subsequence");
          cursor = index + 1;
        }

        // The newest turn with real content is kept whenever it fits.
        const newest = messages[messages.length - 1];
        const newestFits =
          newest &&
          newest.content.trim().length > 0 &&
          newest.content.length <= maxChars &&
          newest.content.length <= maxMessageChars;
        if (newestFits) {
          assert.ok(
            bounded.some((item) => item.role === newest.role),
            "the newest turn is never dropped when it fits",
          );
        }
      },
    ),
    { numRuns: 200 },
  );
});

test("report compaction keeps the limits and the source fields", () => {
  fc.assert(
    fc.property(
      fc.array(report, { maxLength: 10 }),
      fc.integer({ min: 1, max: 5 }),
      fc.integer({ min: 10, max: 500 }),
      (reports, maxReports, maxSummaryChars) => {
        const compacted = compactSchedulerReports(reports, { maxReports, maxSummaryChars });
        assert.ok(compacted.length <= Math.min(maxReports, reports.length));
        for (const [index, item] of compacted.entries()) {
          assert.ok(item.summary.length <= maxSummaryChars);
          assert.equal(item.reportDate, reports[index].reportDate);
          assert.equal(item.sourceLab, reports[index].sourceLab);
        }
      },
    ),
    { numRuns: 150 },
  );
});

test("slot capping keeps at most maxDays per provider and never invents a slot", () => {
  const opening = fc.record({
    providerId: fc.constantFrom("provider-one", "provider-two", "provider-three"),
    slots: fc.array(
      fc.record({
        date: fc
          .date({ noInvalidDate: true, min: new Date("2026-01-01"), max: new Date("2026-02-01") })
          .map((date) => date.toISOString().slice(0, 10)),
        time: fc.constantFrom("09:00", "10:00", "11:00"),
      }),
      { maxLength: 12 },
    ),
  });
  fc.assert(
    fc.property(
      // One entry per provider, as the scheduler builds them.
      fc.uniqueArray(opening, { selector: (entry) => entry.providerId, maxLength: 4 }),
      fc.integer({ min: 1, max: 5 }),
      (openings, maxDays) => {
        const capped = capProviderOpenings(openings, maxDays);
        for (const entry of capped) {
          assert.ok(entry.slots.length > 0);
          assert.ok(new Set(entry.slots.map((slot) => slot.date)).size <= maxDays);
          const source = openings.find((item) => item.providerId === entry.providerId);
          for (const slot of entry.slots) {
            assert.ok(
              source.slots.some((item) => item.date === slot.date && item.time === slot.time),
            );
          }
        }
      },
    ),
    { numRuns: 150 },
  );
});

test("provider matching returns only a provider from the list, and a unique name wins", () => {
  const providers = [
    { id: "provider-one", name: "Dr. Asha Verma" },
    { id: "provider-two", name: "Dr. Ravi Kumar" },
    { id: "provider-three", name: "Dr. Meera Nair" },
  ];
  fc.assert(
    fc.property(fc.string({ maxLength: 80 }), fc.constantFrom(...providers), (text, target) => {
      const matched = matchProviderFromText(`${text} ${target.name} ${text}`, providers);
      assert.ok(matched);
      assert.ok(providers.some((provider) => provider.id === matched.id));
      // The only name in the text is the target's, so it must win.
      assert.equal(matched.id, target.id);
    }),
    { numRuns: 100 },
  );
});
