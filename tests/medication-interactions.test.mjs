// Tests for the pure pairwise interaction matcher.
import assert from "node:assert/strict";
import { test } from "node:test";

import { matchLabelSignals, normalizeDrugName } from "../src/lib/medication-interactions.ts";

test("a decorated recorded name still matches the label's base name", () => {
  const medications = [
    { id: "a", name: "Aspirin" },
    { id: "b", name: "Atorvastatin calcium" },
  ];
  const signals = matchLabelSignals(
    medications,
    new Map([["a", "ATORVASTATIN may interact with this product."]]),
  );
  assert.equal(signals.length, 1);
  assert.deepEqual(signals[0].medicines, ["Aspirin", "Atorvastatin calcium"]);
  assert.match(signals[0].message, /Ask a pharmacist or clinician/);
});

test("a name inside a longer word is not a match", () => {
  const medications = [
    { id: "a", name: "Aspirin" },
    { id: "b", name: "Iron" },
  ];
  assert.equal(
    matchLabelSignals(medications, new Map([["a", "Environmental exposure notes."]])).length,
    0,
  );
});

test("a pair is reported once, never against itself", () => {
  const medications = [
    { id: "a", name: "Warfarin" },
    { id: "b", name: "Aspirin" },
  ];
  const labels = new Map([
    ["a", "Aspirin may increase bleeding risk."],
    ["b", "Warfarin may increase bleeding risk."],
  ]);
  const signals = matchLabelSignals(medications, labels);
  assert.equal(signals.length, 1);
});

test("normalization strips doses, salts and punctuation", () => {
  assert.equal(normalizeDrugName("Metformin 500mg (HCl)"), "metformin");
  assert.equal(normalizeDrugName("ATORVASTATIN-CALCIUM"), "atorvastatin");
  assert.equal(normalizeDrugName("  "), "");
  assert.deepEqual(matchLabelSignals([{ id: "a", name: "X" }], new Map()), []);
});
