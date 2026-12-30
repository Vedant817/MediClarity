// Gap F: summary provider failure must degrade loudly (template + reason),
// never silently pass as a model summary.
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySummaryFailure,
  roundLongDecimalValues,
  summarizeWithFallback,
} from "../src/lib/report-summary.ts";

test("rounds away model-invented long decimals but leaves printed precision (W06)", () => {
  const source = "Total Cholesterol 210 mg/dL, HDL 48 mg/dL, TSH 0.014 mIU/L";
  assert.equal(
    roundLongDecimalValues("Total Cholesterol 5.4305663 mmol/L, HDL 1.2412723 mmol/L.", source),
    "Total Cholesterol 5.43 mmol/L, HDL 1.24 mmol/L.",
  );
  // Printed precision at or below 4dp, and small values, are never touched.
  assert.equal(
    roundLongDecimalValues("TSH 0.014 mIU/L, HbA1c 6.8 %, date 2026-12-30", source),
    "TSH 0.014 mIU/L, HbA1c 6.8 %, date 2026-12-30",
  );
  // A long decimal present VERBATIM in the source is a faithful quote and
  // is preserved exactly (Codex P2 on PR #46).
  assert.equal(
    roundLongDecimalValues("Ratio 1.23456 mg/dL as printed", "Ratio 1.23456 mg/dL"),
    "Ratio 1.23456 mg/dL as printed",
  );
  // The same long digits invented by the model (absent from source) round.
  assert.equal(
    roundLongDecimalValues("Hemoglobin 13.5 g/dL (210.12345 typo)", source),
    "Hemoglobin 13.5 g/dL (210.12 typo)",
  );
});

const LABS = [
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

test("classifies failure kinds machine-readably", () => {
  assert.equal(classifySummaryFailure(new Error("404 model not found")), "model_not_found");
  assert.equal(
    classifySummaryFailure(new Error("fetch failed: ECONNREFUSED")),
    "provider_unreachable",
  );
  assert.equal(
    classifySummaryFailure(new Error('Refusing to send PHI to hosted provider "groq"')),
    "provider_refused",
  );
  assert.equal(classifySummaryFailure(new Error("something else")), "provider_error");
});

test("provider failure degrades to the template with a reason, not a throw", async () => {
  const result = await summarizeWithFallback("report text", LABS, {
    summarize: async () => {
      throw new Error("404 The model `retired/model` does not exist");
    },
  });
  assert.equal(result.degraded, true);
  assert.equal(result.reason, "model_not_found");
  assert.match(result.summary, /Hemoglobin A1c: 6\.8/);
  assert.match(result.summary, /information-only|not a substitute|discuss/i);
});

test("hostile printed names cannot ride the degraded template into banned text", async () => {
  // SysCrit [2/7] proof cases: the template restates printed names/units
  // verbatim, so a banned phrase in a printed name must drop to the
  // curated count-only summary instead.
  const hostile = [
    { test: "you have diabetes", value: 7.1, unit: "mmol/L", flag: "high" },
    { test: "Vitamin D 500", value: 500, unit: "mg", flag: "high" },
  ];
  const result = await summarizeWithFallback("report text", hostile, {
    summarize: async () => {
      throw new Error("provider down");
    },
  });
  assert.equal(result.degraded, true);
  assert.equal(/you have/i.test(result.summary), false);
  assert.equal(/500\s*mg/i.test(result.summary), false);
  const { checkSummaryFaithfulness } = await import("../src/lib/summary-guard.ts");
  assert.equal(checkSummaryFaithfulness(result.summary, hostile).faithful, true);
});

test("successful model summary passes through undegraded", async () => {
  const result = await summarizeWithFallback("report text", LABS, {
    summarize: async () => "A faithful model summary.",
  });
  assert.deepEqual(result, { summary: "A faithful model summary.", degraded: false });
});
