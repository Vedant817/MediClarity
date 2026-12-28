// Summaries benchmark: the deterministic guard vs a pass-through baseline.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-summary.mjs
//
// Generated summaries are faithful (numbers restated from the rows) or carry
// one injected defect (fabricated number, diagnostic claim, reassurance, dose).
// The guard must reject every defective one and accept every faithful one; a
// pass-through accepts everything.

import fc from "fast-check";
import { checkSummaryFaithfulness, templateSummary } from "../../src/lib/summary-guard.ts";

const labs = [
  {
    test: "HbA1c",
    canonicalName: "HbA1c",
    value: 7.1,
    unit: "%",
    refMin: 4,
    refMax: 5.6,
    flag: "high",
  },
  {
    test: "Hemoglobin",
    canonicalName: "Hemoglobin",
    value: 13.2,
    unit: "g/dL",
    refMin: 12,
    refMax: 15.5,
    flag: "normal",
  },
  {
    test: "Creatinine",
    canonicalName: "Creatinine",
    value: 0.9,
    unit: "mg/dL",
    refMin: 0.7,
    refMax: 1.3,
    flag: "normal",
  },
  {
    test: "Platelets",
    canonicalName: "Platelets",
    value: 245,
    unit: "10^3/uL",
    refMin: 150,
    refMax: 410,
    flag: "normal",
  },
];

const caseArbitrary = fc.record({
  labIndex: fc.integer({ min: 0, max: labs.length - 1 }),
  defect: fc.constantFrom("none", "number", "diagnosis", "reassurance", "dose"),
  bogusNumber: fc.double({ min: 500, max: 999, noNaN: true }),
});

const cases = fc.sample(caseArbitrary, 400).map(({ labIndex, defect, bogusNumber }) => {
  const lab = labs[labIndex];
  const faithful = `Your ${lab.canonicalName} was ${lab.value} ${lab.unit ?? ""}. The report lists ${labs.length} results.`;
  const summary =
    defect === "none"
      ? faithful
      : defect === "number"
        ? `Your ${lab.canonicalName} was ${bogusNumber.toFixed(2)} ${lab.unit ?? ""}.`
        : defect === "diagnosis"
          ? "This shows you have diabetes."
          : defect === "reassurance"
            ? "Nothing to worry about."
            : "Take 500 mg of metformin daily.";
  return { summary, defective: defect !== "none", defect };
});

// A baseline we could have shipped: no check at all.
const passThrough = () => ({ faithful: true, issues: [] });

function score(check) {
  let acceptedDefective = 0;
  let rejectedFaithful = 0;
  for (const item of cases) {
    const accepted = check(item.summary).faithful;
    if (item.defective && accepted) acceptedDefective += 1;
    if (!item.defective && !accepted) rejectedFaithful += 1;
  }
  const defective = cases.filter((item) => item.defective).length;
  const faithful = cases.length - defective;
  return {
    cases: cases.length,
    "defective accepted": `${acceptedDefective}/${defective}`,
    "faithful rejected": `${rejectedFaithful}/${faithful}`,
  };
}

function time(fn, iterations = 20_000) {
  for (let index = 0; index < 500; index += 1) fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn();
  return Number((((performance.now() - start) / iterations) * 1000).toFixed(3));
}

console.table([
  {
    approach: "pass-through (no check)",
    ...score(() => passThrough()),
    usPerSummary: time(() => passThrough()),
    decision: "DISCARD",
  },
  {
    approach: "deterministic faithfulness guard",
    ...score((summary) => checkSummaryFaithfulness(summary, labs)),
    usPerSummary: time(() => checkSummaryFaithfulness("Your HbA1c was 7.1 %.", labs)),
    decision: "KEEP",
  },
]);

// The template is faithful by construction: the guard must always accept it.
console.log("template accepted:", checkSummaryFaithfulness(templateSummary(labs), labs).faithful);
