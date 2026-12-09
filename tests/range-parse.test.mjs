// P4 T4.5 — the printed reference-range parser, pinned case by case.
//
// Every case is a real cell shape Indian and international reports print. An
// ambiguous cell must come back empty (the flag then stays unknown), never
// with a guessed bound.
import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePrintedRange, selectBand } from "../src/lib/range-parse.ts";

// [input, expected partial result]
const CASES = [
  ["70-99", { kind: "interval", min: 70, max: 99 }],
  ["70 - 99", { kind: "interval", min: 70, max: 99 }],
  ["70–99", { kind: "interval", min: 70, max: 99 }],
  ["70 to 99", { kind: "interval", min: 70, max: 99 }],
  ["70-99 mg/dL", { kind: "interval", min: 70, max: 99 }],
  ["13.0-17.0", { kind: "interval", min: 13, max: 17 }],
  ["0.5 - 1.5", { kind: "interval", min: 0.5, max: 1.5 }],
  ["4.0 - 5.6 mmol/L", { kind: "interval", min: 4, max: 5.6 }],
  ["150000-450000", { kind: "interval", min: 150000, max: 450000 }],
  ["70–99 (fasting)", { kind: "interval", min: 70, max: 99 }],
  ["<200", { kind: "below", max: 200 }],
  ["< 200 mg/dL", { kind: "below", max: 200 }],
  ["<=200", { kind: "below", max: 200 }],
  ["≤200", { kind: "below", max: 200 }],
  ["up to 200", { kind: "below", max: 200 }],
  ["upto 200", { kind: "below", max: 200 }],
  ["upto 150", { kind: "below", max: 150 }],
  ["max 200", { kind: "below", max: 200 }],
  ["maximum of 200", { kind: "below", max: 200 }],
  ["<1.0", { kind: "below", max: 1 }],
  [">40", { kind: "above", min: 40 }],
  [">=40", { kind: "above", min: 40 }],
  ["≥40", { kind: "above", min: 40 }],
  ["at least 40", { kind: "above", min: 40 }],
  ["not less than 40", { kind: "above", min: 40 }],
  ["minimum 40", { kind: "above", min: 40 }],
  ["> 1000", { kind: "above", min: 1000 }],
  ["Negative", { kind: "qualitative", qualitative: "negative" }],
  ["Negative (-)", { kind: "qualitative", qualitative: "negative" }],
  ["Non-reactive", { kind: "qualitative", qualitative: "non-reactive" }],
  ["Non reactive", { kind: "qualitative", qualitative: "non-reactive" }],
  ["Non-Reactive", { kind: "qualitative", qualitative: "non-reactive" }],
  ["Reactive", { kind: "qualitative", qualitative: "reactive" }],
  ["Positive", { kind: "qualitative", qualitative: "positive" }],
  ["Trace", { kind: "qualitative", qualitative: "trace" }],
  ["Nil", { kind: "qualitative", qualitative: "nil" }],
  ["Absent", { kind: "qualitative", qualitative: "absent" }],
  ["Normal", { kind: "qualitative", qualitative: "normal" }],
  ["Not detected", { kind: "qualitative", qualitative: "not detected" }],
  ["", { kind: "empty" }],
  ["   ", { kind: "empty" }],
  ["---", { kind: "empty" }],
  ["200", { kind: "empty" }],
  ["5.0", { kind: "empty" }],
  ["1:2", { kind: "empty" }],
  ["70-99, 100-150", { kind: "empty" }],
  ["<200; >240", { kind: "empty" }],
  ["Desirable: <200", { kind: "below", max: 200 }],
  ["Desirable: <200; Borderline: 200-239; High: >=240", { kind: "bands", bandCount: 3 }],
  ["Optimal: <100, Borderline: 100-129, High: >=130", { kind: "bands", bandCount: 3 }],
  ["Male: 13-17; Female: 12-15", { kind: "bands", bandCount: 2 }],
  ["Adult: 4.0-5.6; Child: 3.5-5.0", { kind: "bands", bandCount: 2 }],
  ["M: 13-17\nF: 12-15", { kind: "bands", bandCount: 2 }],
  ["H: 12-16; L: 4-10", { kind: "bands", bandCount: 2 }],
  ["Low: <4.0; Normal: 4.0-5.6; High: >5.6", { kind: "bands", bandCount: 3 }],
  ["0-5", { kind: "interval", min: 0, max: 5 }],
];

test("the parser handles every cited cell shape (>=50 cases)", () => {
  assert.ok(CASES.length >= 50, "the table must carry at least 50 cases");
  for (const [input, expected] of CASES) {
    const actual = parsePrintedRange(input);
    const { bandCount, ...rest } = expected;
    for (const [key, value] of Object.entries(rest)) {
      assert.deepEqual(actual[key], value, `${JSON.stringify(input)}: ${key}`);
    }
    if (bandCount !== undefined) {
      assert.equal(actual.bands?.length, bandCount, `${JSON.stringify(input)}: band count`);
    }
    // The raw text is never lost, even when the structure is empty.
    assert.equal(actual.refText, input.trim(), `${JSON.stringify(input)}: refText`);
  }
});

test("a band is chosen only when the document prints the patient's age or sex", () => {
  const bands = parsePrintedRange("Male: 13-17; Female: 12-15").bands;
  assert.deepEqual(selectBand(bands, { sex: "male" }), {
    label: "Male",
    text: "13-17",
    min: 13,
    max: 17,
  });
  assert.equal(selectBand(bands, {}), null, "no patient sex: cannot pick one");
  assert.equal(selectBand(bands, { sex: "other" }), null);

  const ages = parsePrintedRange("Adult: 4.0-5.6; Child: 3.5-5.0").bands;
  assert.equal(selectBand(ages, { age: 30 })?.label, "Adult");
  assert.equal(selectBand(ages, { age: 10 })?.label, "Child");
  assert.equal(selectBand(ages, { age: 17 })?.label, "Child");
  assert.equal(selectBand(ages, { age: 17 })?.label, "Child");
  assert.equal(selectBand(ages, { age: 50 })?.label, "Adult");
  assert.equal(selectBand(ages, {}), null, "no patient age: cannot pick one");
  assert.equal(selectBand(ages, { age: 130 }), null);

  const numeric = parsePrintedRange("18-60 years: 4.0-5.6; >60 years: 4.5-6.0").bands;
  assert.equal(selectBand(numeric, { age: 40 })?.label, "18-60 years");
  assert.equal(selectBand(numeric, { age: 70 })?.label, ">60 years");

  const unlabelled = parsePrintedRange("Desirable: <200; High: >=240").bands;
  assert.equal(selectBand(unlabelled, {}), null, "several possible bands: none selected");
});
