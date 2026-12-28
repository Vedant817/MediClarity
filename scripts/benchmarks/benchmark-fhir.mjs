// FHIR export benchmark: the shipped observation builder vs a minimal export.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-fhir.mjs
//
// The naive export is what a minimal implementation emits: a display text and a
// value, no coding system, no provenance. The metric is how many observations a
// receiving clinical system can actually act on.

import { labToFhirObservation } from "../../src/lib/fhir.ts";
import { normalizeLab } from "../../src/lib/labs.ts";

const ROWS = 200;
const labs = Array.from({ length: ROWS }, (_, index) => {
  const lab = normalizeLab({
    test: ["HbA1c", "Fasting Blood Sugar", "Creatinine", "Sodium", "Unknown Marker"][index % 5],
    value: 5 + (index % 60) / 10,
    unit: ["%", "mg/dL", "mg/dL", "mmol/L", "widgets"][index % 5],
    refMin: 1,
    refMax: 20,
    sourceLab: index % 2 ? "Lab A" : "Lab B",
    reportDate: "2026-01-05",
  });
  // Half the rows uncoded, as a legacy record would be.
  return index % 2 ? { ...lab, loinc: undefined, loincReview: undefined } : lab;
});

const naive = (lab) => ({
  resourceType: "Observation",
  status: "final",
  code: { text: lab.test },
  valueQuantity: { value: lab.value, unit: lab.unit },
});

const shipped = labs.map(labToFhirObservation);
const minimal = labs.map(naive);

const hasSystemCode = (observation) =>
  (observation.code?.coding ?? []).some((coding) => coding.system && coding.code);
const hasLoinc = (observation) =>
  (observation.code?.coding ?? []).some((coding) => coding.system === "http://loinc.org");
const hasProvenance = (observation) =>
  Array.isArray(observation.extension) && observation.extension.length > 0;
const hasUnit = (observation) => Boolean(observation.valueQuantity?.unit);

function summarize(observations) {
  return {
    "machine-readable code": `${observations.filter(hasSystemCode).length}/${ROWS}`,
    "LOINC coding": `${observations.filter(hasLoinc).length}/${ROWS}`,
    provenance: `${observations.filter(hasProvenance).length}/${ROWS}`,
    unit: `${observations.filter(hasUnit).length}/${ROWS}`,
    "bytes per observation": Math.round(
      observations.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0) /
        observations.length,
    ),
  };
}

function time(fn, iterations = 500) {
  for (let index = 0; index < 50; index += 1) fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn();
  return Number((((performance.now() - start) / iterations) * 1000).toFixed(1));
}

console.table([
  {
    approach: "naive export (text + value)",
    ...summarize(minimal),
    usPerRow: time(() => labs.forEach(naive)),
    decision: "DISCARD",
  },
  {
    approach: "shipped builder (coded + provenance)",
    ...summarize(shipped),
    usPerRow: time(() => labs.forEach(labToFhirObservation)),
    decision: "KEEP",
  },
]);
