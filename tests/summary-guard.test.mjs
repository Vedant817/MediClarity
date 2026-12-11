// P4 T4.10 — the summary faithfulness guard, with seeded unfaithful summaries.
//
// Each case here is a summary a model could plausibly write that says something
// the structured rows do not support. The guard must catch it, and the final
// fallback must always be the deterministic template.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkSummaryFaithfulness,
  guardSummary,
  templateSummary,
} from "../src/lib/summary-guard.ts";

const labs = [
  {
    test: "Hemoglobin",
    canonicalName: "Hemoglobin",
    value: 13.2,
    unit: "g/dL",
    refMin: 13,
    refMax: 17,
    flag: "normal",
  },
  {
    test: "Fasting Glucose",
    canonicalName: "Glucose",
    value: 5.55,
    unit: "mmol/L",
    refMin: 3.9,
    refMax: 5.6,
    flag: "normal",
  },
  {
    test: "Platelets",
    canonicalName: "Platelets",
    value: 150,
    unit: "10^3/uL",
    refMin: 150,
    refMax: 450,
    flag: "normal",
  },
];

function kinds(summary) {
  return checkSummaryFaithfulness(summary, labs).issues.map((issue) => issue.kind);
}

test("a summary that only restates the rows is faithful", () => {
  const result = checkSummaryFaithfulness(
    "Hemoglobin is 13.2 g/dL, glucose is 5.55 mmol/L, and platelets are 150 10^3/uL.",
    labs,
  );
  assert.deepEqual(result.issues, []);
  assert.equal(result.faithful, true);
});

test("a number the rows do not contain is caught", () => {
  assert.deepEqual(kinds("Hemoglobin is 15.8 g/dL."), ["number"]);
  assert.deepEqual(kinds("Glucose is 5.7 mmol/L."), ["number"]);
});

test("rounding within one percent is tolerated, rounding beyond it is not", () => {
  assert.deepEqual(kinds("Glucose is 5.6 mmol/L."), []);
  assert.deepEqual(kinds("Glucose is 5.4 mmol/L."), ["number"]);
});

test("unit digits, list markers, dates and 112 are not treated as values", () => {
  assert.deepEqual(kinds("Platelets 150 10^3/uL."), []);
  assert.deepEqual(kinds("1. Hemoglobin 13.2\n2. Glucose 5.55"), []);
  assert.deepEqual(kinds("Reported 2026-10-15: hemoglobin 13.2."), []);
  assert.deepEqual(kinds("If you feel unwell, call 112."), []);
});

test("counts of the rows are allowed", () => {
  assert.deepEqual(kinds("3 results were read, and 0 are high."), []);
  assert.deepEqual(kinds("2 results are high."), ["number"]);
});

test("an analyte the report never measured is caught", () => {
  const result = checkSummaryFaithfulness("Hemoglobin 13.2 and creatinine 0.9 mg/dL.", labs);
  assert.ok(
    result.issues.some((issue) => issue.kind === "analyte" && /Creatinine/.test(issue.detail)),
  );
});

test("a diagnostic claim is banned", () => {
  assert.ok(kinds("You have anemia.").includes("banned"));
  assert.ok(kinds("This confirms that you have diabetes.").includes("banned"));
  assert.ok(kinds("You are suffering from an infection.").includes("banned"));
});

test("reassurance is banned", () => {
  assert.ok(kinds("Nothing to worry about.").includes("banned"));
  assert.ok(kinds("There is no need to see a doctor.").includes("banned"));
  assert.ok(kinds("Probably normal.").includes("banned"));
  assert.ok(kinds("You're fine.").includes("banned"));
});

test("a dose is out of scope, but a concentration is not", () => {
  assert.ok(kinds("Take 500 mg twice daily.").includes("dosage"));
  assert.deepEqual(kinds("Hemoglobin is 13.2 g/dL."), []);
});

test("the template is deterministic, restates the rows, and carries the notice", () => {
  const once = templateSummary(labs);
  assert.equal(templateSummary(labs), once);
  for (const lab of labs) assert.ok(once.includes(lab.canonicalName), lab.canonicalName);
  assert.match(once, /not medical advice/);
  assert.doesNotMatch(once, /you have|diagnos/i);
  assert.match(templateSummary([]), /No structured lab results/);
});

test("the guard falls back to the template when regeneration is unavailable", async () => {
  const result = await guardSummary({ summary: "You have anemia.", labs });
  assert.equal(result.fellBack, true);
  assert.equal(result.attempts, 1);
  assert.match(result.summary, /## Your results/);
  assert.match(result.summary, /not medical advice/);
  assert.doesNotMatch(result.summary, /you have/i);
});

test("the guard keeps a regenerated faithful summary", async () => {
  let calls = 0;
  const result = await guardSummary({
    summary: "Hemoglobin is 99 g/dL.",
    labs,
    regenerate: async () => {
      calls += 1;
      return "Hemoglobin is 13.2 g/dL.";
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.attempts, 2);
  assert.equal(result.fellBack, false);
  assert.equal(result.summary, "Hemoglobin is 13.2 g/dL.");
});

test("the guard falls back when regeneration is still unfaithful", async () => {
  const result = await guardSummary({
    summary: "Hemoglobin is 99 g/dL.",
    labs,
    regenerate: async () => "You have anemia, hemoglobin 88.",
  });
  assert.equal(result.fellBack, true);
  assert.equal(result.attempts, 2);
  assert.ok(result.issues.length > 0);
  assert.match(result.summary, /## Your results/);
});

test("canonical-name templates check faithful (HbA1c, Free T4 digits in names)", () => {
  const hba1c = [
    {
      test: "HbA1c",
      canonicalName: "Hemoglobin A1c",
      value: 6.8,
      unit: "%",
      refMin: 4,
      refMax: 5.6,
      flag: "high",
    },
  ];
  assert.equal(checkSummaryFaithfulness(templateSummary(hba1c), hba1c).faithful, true);
  const t4 = [
    {
      test: "Free T4",
      canonicalName: "Free T4",
      value: 1.05,
      unit: "ng/dL",
      refMin: 0.7,
      refMax: 1.8,
      flag: "normal",
    },
  ];
  const t4Check = checkSummaryFaithfulness(templateSummary(t4), t4);
  assert.equal(t4Check.issues.filter((i) => i.kind === "number").length, 0);
});

test("guard fallback itself is faithful even for hostile printed names", async () => {
  const hostile = [{ test: "you have diabetes", value: 7.1, unit: "mmol/L", flag: "high" }];
  const result = await guardSummary({ summary: "You have diabetes, take 500 mg.", labs: hostile });
  assert.equal(result.fellBack, true);
  assert.equal(checkSummaryFaithfulness(result.summary, hostile).faithful, true);
  assert.equal(/you have/i.test(result.summary), false);
});
