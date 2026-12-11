// Gap F: summary provider failure must degrade loudly (template + reason),
// never silently pass as a model summary.
import test from "node:test";
import assert from "node:assert/strict";
import { classifySummaryFailure, summarizeWithFallback } from "../src/lib/report-summary.ts";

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

test("successful model summary passes through undegraded", async () => {
  const result = await summarizeWithFallback("report text", LABS, {
    summarize: async () => "A faithful model summary.",
  });
  assert.deepEqual(result, { summary: "A faithful model summary.", degraded: false });
});
