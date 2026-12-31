// U07 (reliability plan §5.1): possible-duplicate detection flags a
// strong row overlap for human review. It never merges, and weak
// signals (one shared analyte, similar dates) never qualify.
import test from "node:test";
import assert from "node:assert/strict";
import { findPossibleDuplicate } from "../src/lib/duplicate-detection.ts";

const row = (name, value, unit = "mg/dL") => ({
  canonicalName: name,
  test: name,
  value,
  unit,
  original: { value, unit },
});

const PANEL = [
  row("Hemoglobin", 13.2, "g/dL"),
  row("Platelets", 245, "x10^3/uL"),
  row("Creatinine", 0.9),
  row("Glucose", 95),
  row("Urea", 28),
];

test("a near-identical re-upload (photo of the same report) is flagged", () => {
  const again = PANEL.map((r) => ({ ...r }));
  const hit = findPossibleDuplicate(again, [{ id: "report-original", rows: PANEL }]);
  assert.equal(hit, "report-original");
});

test("a corrected value or two still overlaps strongly", () => {
  const corrected = PANEL.map((r, i) => (i < 2 ? { ...r, value: r.value + 1 } : r));
  // 3 of 5 rows still identical → meets the ≥3 rows and ≥50% bar.
  assert.equal(findPossibleDuplicate(corrected, [{ id: "r1", rows: PANEL }]), "r1");
});

test("one shared analyte never qualifies", () => {
  const single = [row("Hemoglobin", 13.2, "g/dL")];
  assert.equal(findPossibleDuplicate(single, [{ id: "r1", rows: PANEL }]), null);
});

test("below-half overlap does not qualify", () => {
  const mostlyDifferent = [
    row("Hemoglobin", 13.2, "g/dL"),
    row("Sodium", 140, "mmol/L"),
    row("Potassium", 4.1, "mmol/L"),
  ];
  assert.equal(findPossibleDuplicate(mostlyDifferent, [{ id: "r1", rows: PANEL }]), null);
});

test("unit differences make rows distinct (no cross-unit false match)", () => {
  const siUnits = PANEL.map((r) => ({
    ...r,
    unit: "mmol/L",
    original: { value: r.value, unit: "mmol/L" },
  }));
  assert.equal(findPossibleDuplicate(siUnits, [{ id: "r1", rows: PANEL }]), null);
});

test("strongest overlap wins; ties are deterministic", () => {
  const full = PANEL.map((r) => ({ ...r }));
  const partial = PANEL.slice(0, 3).map((r) => ({ ...r }));
  assert.equal(
    findPossibleDuplicate(full, [
      { id: "b-partial", rows: partial },
      { id: "a-full", rows: PANEL },
    ]),
    "a-full",
  );
  assert.equal(
    findPossibleDuplicate(full, [
      { id: "z-copy", rows: PANEL },
      { id: "a-copy", rows: PANEL },
    ]),
    "a-copy",
  );
});

test("empty inputs never flag", () => {
  assert.equal(findPossibleDuplicate([], [{ id: "r1", rows: PANEL }]), null);
  assert.equal(findPossibleDuplicate(PANEL, []), null);
  assert.equal(findPossibleDuplicate(PANEL, [{ id: "r1", rows: [] }]), null);
});
