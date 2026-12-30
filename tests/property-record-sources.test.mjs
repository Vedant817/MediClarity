// Property tests for the record-chat grounding list.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { recordSources } from "../src/lib/record-sources.ts";

const report = fc.record({
  label: fc.string({ maxLength: 200 }),
  date: fc.option(fc.constant("2026-01-05"), { nil: null }),
});

test("the source list never carries ids or values, and is bounded", () => {
  fc.assert(
    fc.property(
      fc.array(report, { maxLength: 10 }),
      fc.nat({ max: 50 }),
      fc.nat({ max: 20 }),
      (reports, medicationCount, appointmentCount) => {
        const sources = recordSources({ reports, medicationCount, appointmentCount });
        assert.ok(sources.length <= 8);
        for (const source of sources) {
          assert.deepEqual(Object.keys(source).sort(), keysFor(source));
          assert.ok(source.label.length <= 120);
          assert.doesNotMatch(source.label, /^\s|\s$/);
        }
        // A report is only listed when it had a real label.
        const labeled = reports.filter((item) => item.label.trim().length > 0).length;
        assert.equal(
          sources.filter((source) => source.type === "report").length,
          Math.min(labeled, 6),
        );
        assert.equal(
          sources.some((source) => source.type === "medications"),
          medicationCount > 0,
        );
        assert.equal(
          sources.some((source) => source.type === "appointments"),
          appointmentCount > 0,
        );
      },
    ),
    { numRuns: 200 },
  );
});

function keysFor(source) {
  if (source.type === "report") return ["date", "label", "type"];
  return ["count", "label", "type"];
}

test("an empty record has no sources", () => {
  assert.deepEqual(recordSources({ reports: [], medicationCount: 0, appointmentCount: 0 }), []);
});

test("labels are cleaned and capped", () => {
  const [source] = recordSources({
    reports: [{ label: `  Report\n\t${"x".repeat(500)}  `, date: "2026-01-05" }],
    medicationCount: 0,
    appointmentCount: 0,
  });
  assert.equal(source.label.length, 120);
  assert.doesNotMatch(source.label, /\n|\t/);
  assert.equal(source.date, "2026-01-05");
});
