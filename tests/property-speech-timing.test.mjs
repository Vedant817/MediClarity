// Properties of the speech watchdog: monotone, bounded, and never shorter
// than the answer needs while under its cap.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { speechWatchdogMs } from "../src/lib/speech-timing.ts";

const words = fc.integer({ min: 0, max: 2000 });
const answer = (count) => Array.from({ length: count }, () => "word").join(" ");

test("the watchdog grows with the answer and stays within its bounds", () => {
  fc.assert(
    fc.property(words, fc.integer({ min: 0, max: 200 }), (count, extra) => {
      const short = speechWatchdogMs(answer(count));
      const longer = speechWatchdogMs(answer(count + extra));
      assert.ok(longer >= short);
      assert.ok(short >= 12_000 && short <= 90_000);
    }),
    { numRuns: 300 },
  );
});

test("under the cap it always allows the expected speech plus grace", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 190 }), (count) => {
      const expected = (count / 145) * 60_000 + 8_000;
      assert.ok(speechWatchdogMs(answer(count)) >= expected - 1, String(count));
    }),
    { numRuns: 200 },
  );
});

test("empty and whitespace answers get the minimum, very long ones the maximum", () => {
  for (const text of ["", "   ", "\n\t"]) assert.equal(speechWatchdogMs(text), 12_000);
  assert.equal(speechWatchdogMs(answer(5000)), 90_000);
});
