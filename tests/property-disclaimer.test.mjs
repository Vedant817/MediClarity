// Property test for the disclaimer guard (from the fixed bug "enforce the
// disclaimer server-side"): whatever the model writes, the output carries
// exactly one notice, and an existing notice is never duplicated.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  aiDisclaimer,
  DISCLAIMER_BASE,
  DISCLAIMER_VARIANTS,
  ensureDisclaimer,
} from "../src/lib/disclaimers.ts";

function countOf(haystack, needle) {
  return haystack.toLowerCase().split(needle.toLowerCase()).length - 1;
}

test("ensureDisclaimer leaves exactly one notice, appending only when absent", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 300 }), (text) => {
      const notice = aiDisclaimer("api");
      const output = ensureDisclaimer(text);
      assert.ok(
        output.toLowerCase().includes(notice.toLowerCase()),
        "the output always carries the notice",
      );
      const before = countOf(text, notice);
      const after = countOf(output, notice);
      assert.equal(after, before === 0 ? 1 : before, "never duplicates an existing notice");
    }),
    { numRuns: 300 },
  );
});

test("text that already ends with the notice is returned unchanged", () => {
  fc.assert(
    fc.property(fc.string(), (prefix) => {
      const text = `${prefix}${aiDisclaimer("api")}`;
      return ensureDisclaimer(text) === text;
    }),
    { numRuns: 200 },
  );
});

test("every variant is information-only and appended once", () => {
  for (const variant of DISCLAIMER_VARIANTS) {
    const notice = aiDisclaimer(variant);
    assert.match(notice, /^For information only, not (medical advice|a diagnosis)/, variant);
    const output = ensureDisclaimer("A summary with no notice.", variant);
    assert.equal(countOf(output, notice), 1, variant);
  }
});
