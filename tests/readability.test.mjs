// Properties of the readability metric, and the plain-language ceiling applied
// to the product's own patient-facing copy.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { readability, syllablesIn } from "../src/lib/readability.ts";
import { aiDisclaimer, DISCLAIMER_VARIANTS } from "../src/lib/disclaimers.ts";
import { templateSummary } from "../src/lib/summary-guard.ts";

test("syllables are a floor of one per word and ignore punctuation", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 40 }), (word) => {
      const count = syllablesIn(word);
      assert.ok(Number.isInteger(count) && count >= 0);
      if (/[a-z]/i.test(word)) assert.ok(count >= 1);
      assert.equal(syllablesIn(`${word}!?`), count);
    }),
    { numRuns: 300 },
  );
});

test("more syllables per word never raises reading ease", () => {
  const simple = readability("cat cat cat cat cat cat cat cat").readingEase;
  const complex = readability(
    "extraordinary extraordinary extraordinary extraordinary",
  ).readingEase;
  assert.ok(simple > complex, `${simple} > ${complex}`);
});

test("empty text has no score, arbitrary text never throws", () => {
  assert.equal(readability(""), null);
  assert.equal(readability("   "), null);
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (text) => {
      const result = readability(text);
      if (result) {
        assert.ok(Number.isFinite(result.readingEase));
        assert.ok(Number.isFinite(result.gradeLevel));
      }
    }),
    { numRuns: 300 },
  );
});

test("the deterministic summary stays at a plain-language grade", () => {
  const labs = [
    { test: "HbA1c", canonicalName: "HbA1c", value: 7.1, unit: "%", flag: "high" },
    { test: "Hemoglobin", canonicalName: "Hemoglobin", value: 13.2, unit: "g/dL", flag: "normal" },
    { test: "Creatinine", canonicalName: "Creatinine", value: 0.9, unit: "mg/dL", flag: "normal" },
  ];
  const summary = templateSummary(labs);
  const score = readability(summary);
  assert.ok(score);
  // Grade 12 is a hard ceiling for copy a patient reads about their own labs.
  assert.ok(score.gradeLevel <= 12, `grade ${score.gradeLevel}: ${summary}`);
});

test("every disclaimer variant stays readable", () => {
  for (const variant of DISCLAIMER_VARIANTS) {
    const score = readability(aiDisclaimer(variant));
    assert.ok(score, variant);
    assert.ok(score.gradeLevel <= 14, `${variant}: grade ${score.gradeLevel}`);
  }
});
