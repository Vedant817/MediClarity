// P4 — what a patient is told about a reference range.
//
// The rule is that a range exists only when the lab printed one. A dash or an
// empty cell is not neutral: it reads as "there is a range and it does not
// matter", which is the same failure as inventing one. These tests pin the copy
// and the one-sided cases that Indian printouts commonly use.
import assert from "node:assert/strict";
import { test } from "node:test";

import { NO_RANGE_COPY, formatReferenceRange, hasPrintedRange } from "../src/lib/range-display.ts";

test("the printed range text is shown verbatim when the lab provided one", () => {
  assert.equal(
    formatReferenceRange({
      refMin: 3.88,
      refMax: 5.49,
      refText: "70-99 mg/dL",
      referenceRangeSource: "lab_provided",
    }),
    "70-99 mg/dL",
  );
  // An explicit not_provided still wins over stray text: the extractor said the
  // lab printed no interval.
  assert.equal(
    formatReferenceRange({
      refText: "70-99",
      referenceRangeSource: "not_provided",
    }),
    NO_RANGE_COPY,
  );
});

test("no printed interval says so, instead of a dash", () => {
  assert.equal(formatReferenceRange({}), NO_RANGE_COPY);
  assert.equal(formatReferenceRange({ refMin: null, refMax: null }), NO_RANGE_COPY);
  assert.equal(formatReferenceRange({ referenceRangeSource: "not_provided" }), NO_RANGE_COPY);
  assert.match(NO_RANGE_COPY, /lab/i, "the copy must say who would have provided it");
});

test("a two-sided interval prints both bounds", () => {
  assert.equal(formatReferenceRange({ refMin: 13, refMax: 17 }), "13–17");
});

test("one-sided intervals are shown as printed, not widened", () => {
  // "<200" and ">40" are common on Indian lipid printouts; turning either into
  // a two-sided interval would invent a bound the lab never printed.
  assert.equal(formatReferenceRange({ refMax: 200 }), "< 200");
  assert.equal(formatReferenceRange({ refMin: 40 }), "> 40");
  assert.equal(formatReferenceRange({ refMin: 0 }), "> 0");
});

test("a zero bound is a real bound", () => {
  assert.equal(formatReferenceRange({ refMin: 0, refMax: 3 }), "0–3");
  assert.equal(formatReferenceRange({ refMin: 0, refMax: null }), "> 0");
});

test("hasPrintedRange agrees with the formatter", () => {
  assert.equal(hasPrintedRange({}), false);
  assert.equal(hasPrintedRange({ refMin: null, refMax: null }), false);
  assert.equal(hasPrintedRange({ refMin: 0 }), true, "a zero lower bound was printed");
  assert.equal(hasPrintedRange({ refMax: 5 }), true);
});

test("stray bounds on a row the extractor marked not_provided are never shown", () => {
  // The row records that the lab printed no interval; bounds that appear next to
  // that mark are extraction noise, and showing them would invent a range.
  const noisy = { refMin: 4, refMax: 10, referenceRangeSource: "not_provided" };
  assert.equal(formatReferenceRange(noisy), NO_RANGE_COPY);
  assert.equal(hasPrintedRange(noisy), false);
});
