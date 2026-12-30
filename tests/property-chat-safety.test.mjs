// Property tests for the diagnosis gate: a condition question is always
// refused, a lab-value question is never refused, and no phrasing of one can
// hide the other.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { isDiagnosisSeeking } from "../src/lib/chat-safety.ts";

const LEAD = fc.constantFrom(
  "do I have",
  "could I have",
  "might I have",
  "is it possible that I have",
  "I think I have",
  "do you think I have",
);
const CONDITION = fc.constantFrom(
  "cancer",
  "diabetes",
  "anemia",
  "thyroid disease",
  "leukemia",
  "kidney failure",
  "hepatitis",
);
const LAB_VALUE = fc.constantFrom(
  "low hemoglobin",
  "high cholesterol",
  "glucose 120",
  "tsh 2.1",
  "platelets 150",
  "low vitamin d",
);

test("a condition question is always refused", () => {
  fc.assert(
    fc.property(LEAD, CONDITION, (lead, condition) => {
      assert.equal(isDiagnosisSeeking(`${lead} ${condition}?`), true, `${lead} ${condition}`);
    }),
    { numRuns: 100 },
  );
});

test("a lab-value question is never refused", () => {
  fc.assert(
    fc.property(LEAD, LAB_VALUE, (lead, value) => {
      assert.equal(isDiagnosisSeeking(`${lead} ${value}?`), false, `${lead} ${value}`);
    }),
    { numRuns: 100 },
  );
});

test("a benign first clause cannot shield a later condition", () => {
  fc.assert(
    fc.property(CONDITION, (condition) => {
      assert.equal(
        isDiagnosisSeeking(`do I have low hemoglobin and also do I have ${condition}?`),
        true,
      );
    }),
    { numRuns: 20 },
  );
});

test("arbitrary text never throws", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (text) => {
      assert.equal(typeof isDiagnosisSeeking(text), "boolean");
    }),
    { numRuns: 300 },
  );
  assert.equal(isDiagnosisSeeking("   "), false);
});
