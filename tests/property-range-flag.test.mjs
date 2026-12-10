// Property tests for range and flag handling, from the fixed bugs
// "never accept an extracted flag without a printed range" (72b88ff) and
// "honour not_provided / never widen a one-sided interval" (dca9012).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { normalizeLab } from "../src/lib/labs.ts";
import { formatReferenceRange, hasPrintedRange, NO_RANGE_COPY } from "../src/lib/range-display.ts";

const value = fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true });
const bound = fc.option(fc.double({ min: 0, max: 500, noNaN: true }), { nil: null });

test("an extracted flag is never believed without a printed range", () => {
  fc.assert(
    fc.property(
      value,
      bound,
      bound,
      fc.constantFrom("high", "low", "normal"),
      (result, refMin, refMax, extractedFlag) => {
        const lab = normalizeLab({
          test: "HbA1c",
          value: result,
          unit: "%",
          refMin: refMin ?? undefined,
          refMax: refMax ?? undefined,
          flag: extractedFlag,
        });
        if (refMin == null && refMax == null) {
          assert.equal(lab.flag, "unknown", "no range means no flag");
          return;
        }
        // The flag is recomputed from the stored bounds, never copied. The
        // stored values are rounded, so the expectation uses them, not the
        // raw generated numbers.
        if (lab.refMin != null && lab.value < lab.refMin) assert.equal(lab.flag, "low");
        else if (lab.refMax != null && lab.value > lab.refMax) assert.equal(lab.flag, "high");
        else assert.equal(lab.flag, "normal");
      },
    ),
    { numRuns: 300 },
  );
});

test("the formatter never invents a bound", () => {
  fc.assert(
    fc.property(
      bound,
      bound,
      fc.option(fc.string({ maxLength: 40 })),
      (refMin, refMax, refText) => {
        const text = formatReferenceRange({
          refMin,
          refMax,
          refText,
          referenceRangeSource: "lab_provided",
        });
        if (text === NO_RANGE_COPY) return;
        if (refText?.trim() && text === refText.trim()) return; // verbatim by design
        const allowed = new Set(
          [refMin, refMax].filter((item) => item != null).map((item) => String(item)),
        );
        for (const number of text.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g) ?? []) {
          assert.ok(allowed.has(number), `invented ${number} in ${text}`);
        }
      },
    ),
    { numRuns: 300 },
  );
});

test("not_provided hides bounds and text, and the flag helpers agree", () => {
  fc.assert(
    fc.property(bound, bound, fc.option(fc.string()), (refMin, refMax, refText) => {
      const notProvided = {
        refMin,
        refMax,
        refText,
        referenceRangeSource: "not_provided",
      };
      assert.equal(formatReferenceRange(notProvided), NO_RANGE_COPY);
      assert.equal(hasPrintedRange(notProvided), false);

      const provided = { refMin, refMax, refText, referenceRangeSource: "lab_provided" };
      assert.equal(
        hasPrintedRange(provided),
        formatReferenceRange(provided) !== NO_RANGE_COPY,
        "the two helpers must agree",
      );
    }),
    { numRuns: 300 },
  );
});
