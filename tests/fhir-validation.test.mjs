// Property test for the FHIR export invariants: every observation the builder
// emits for arbitrary normalized labs must validate.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { labToFhirObservation } from "../src/lib/fhir.ts";
import { validateObservation } from "../src/lib/fhir-validation.ts";
import { normalizeLab } from "../src/lib/labs.ts";

const printedName = fc.constantFrom(
  "HbA1c",
  "Fasting Blood Sugar",
  "Creatinine",
  "Sodium",
  "Unknown Marker",
);
const unit = fc.constantFrom("%", "mg/dL", "mmol/L", "g/dL", "widgets");
const value = fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true });
const bound = fc.option(fc.double({ min: 0, max: 1000, noNaN: true }), { nil: null });

test("every exported observation validates against the R4 invariants we rely on", () => {
  fc.assert(
    fc.property(printedName, value, unit, bound, bound, (name, result, units, refMin, refMax) => {
      const lab = normalizeLab({
        test: name,
        value: result,
        unit: units,
        refMin: refMin ?? undefined,
        refMax: refMax ?? undefined,
        sourceLab: "Lab A",
      });
      const observation = labToFhirObservation(lab);
      assert.deepEqual(validateObservation(observation), []);
    }),
    { numRuns: 300 },
  );
});

test("the validator rejects a resource that breaks an invariant", () => {
  const lab = normalizeLab({ test: "HbA1c", value: 7.1, unit: "%", refMin: 4, refMax: 5.6 });
  const valid = labToFhirObservation(lab);
  assert.deepEqual(validateObservation(valid), []);

  assert.deepEqual(validateObservation({ ...valid, status: "done" }), [
    "status done is not a FHIR status",
  ]);
  assert.ok(
    validateObservation({ ...valid, valueQuantity: { value: "7.1" } }).includes(
      "valueQuantity.value must be a number",
    ),
  );
  assert.ok(
    validateObservation({
      ...valid,
      referenceRange: [{ low: { value: 10, unit: "%" }, high: { value: 5, unit: "%" } }],
    }).some((problem) => problem.includes("above high")),
  );
  assert.ok(
    validateObservation({
      ...valid,
      code: { coding: [{ system: "loinc.org", code: "4548-4" }] },
    }).some((problem) => problem.includes("absolute system")),
  );
});
