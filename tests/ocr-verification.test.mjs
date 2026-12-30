// Tests for the OCR confusable-character advisory.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { suspectNumericTokens } from "../src/lib/ocr-verification.ts";

test("numeric tokens with confusable letters are flagged with a suggestion", () => {
  assert.deepEqual(suspectNumericTokens("Platelets 245 1043/ul 150"), [
    { token: "1043/ul", suggestion: "1043/u1" },
  ]);
  assert.deepEqual(suspectNumericTokens("S.6 and O.9"), [
    { token: "S.6", suggestion: "5.6" },
    { token: "O.9", suggestion: "0.9" },
  ]);
});

test("clean numeric and unit tokens are not flagged", () => {
  for (const text of [
    "10^3/uL",
    "0.7 - 1.3",
    "13.2 g/dL",
    "HbA1C",
    "4.0-56",
    "the report is ready",
  ]) {
    assert.deepEqual(suspectNumericTokens(text), [], text);
  }
});

test("it never rewrites, only suggests, and never throws", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (text) => {
      const suspects = suspectNumericTokens(text);
      for (const suspect of suspects) {
        assert.equal(suspect.suggestion.length, suspect.token.length);
        assert.ok(/\d/.test(suspect.token));
        // The suggestion only turns confusable letters into digits.
        for (const [index, character] of [...suspect.token].entries()) {
          if (suspect.suggestion[index] !== character) {
            assert.match(character, /[OoDIlSsBZGqg]/);
            assert.match(suspect.suggestion[index], /\d/);
          }
        }
      }
    }),
    { numRuns: 300 },
  );
});
