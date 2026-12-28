// Trends benchmark: the shipped series logic vs the naive grouping.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-trends.mjs
//
// The naive approach is the common shortcut: group by canonical name and
// order by when rows were stored. It is faster, but it mixes units and tests
// and can invert the time order. Both run on the same generated corpus.

import fc from "fast-check";
import { buildSeries } from "../../src/lib/trend-series.ts";

const corpus = fc
  .sample(
    fc.array(
      fc.record({
        id: fc.uuid(),
        canonicalName: fc.constantFrom("Glucose", "HbA1c", "TSH"),
        test: fc.constantFrom("Fasting Blood Sugar", "Postprandial Blood Sugar", "HbA1c", "TSH"),
        value: fc.double({ min: 1, max: 200, noNaN: true }),
        unit: fc.constantFrom("mg/dL", "mmol/L", "%", "mIU/L"),
        ucumUnit: fc.constantFrom("mg/dL", "mmol/L", "%", "mIU/L"),
        flag: fc.constant("normal"),
        date: fc
          .date({ noInvalidDate: true, min: new Date("2024-01-01"), max: new Date("2026-01-01") })
          .map((date) => date.toISOString()),
        uploadedAt: fc
          .date({ noInvalidDate: true, min: new Date("2024-01-01"), max: new Date("2026-01-01") })
          .map((date) => date.toISOString()),
        original: fc.constant({ value: 1, unit: "%" }),
      }),
      { minLength: 200, maxLength: 200 },
    ),
    5,
  )
  .flat();

// Naive: one series per canonical name, points in upload order.
function naive(labs) {
  const groups = new Map();
  for (const lab of labs) {
    const group = groups.get(lab.canonicalName) ?? [];
    group.push(lab);
    groups.set(lab.canonicalName, group);
  }
  return [...groups.entries()].map(([name, points]) => ({
    name,
    points: [...points].sort((a, b) => (a.uploadedAt < b.uploadedAt ? -1 : 1)),
  }));
}

function audit(series) {
  let mixedUnits = 0;
  let misordered = 0;
  for (const item of series) {
    if (new Set(item.points.map((point) => point.ucumUnit ?? point.unit)).size > 1) mixedUnits += 1;
    for (let index = 1; index < item.points.length; index += 1) {
      if (item.points[index - 1].date > item.points[index].date) misordered += 1;
    }
  }
  return { series: series.length, mixedUnits, misordered };
}

function time(fn, iterations = 20) {
  for (let index = 0; index < 3; index += 1) fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn();
  return Number(((performance.now() - start) / iterations).toFixed(2));
}

const shipped = audit(buildSeries(corpus));
const shortcut = audit(naive(corpus));

console.table([
  {
    approach: "group by name + unit + analyte code",
    ...shipped,
    msPerRun: time(() => buildSeries(corpus)),
    decision: "KEEP",
  },
  {
    approach: "group by name, order by upload",
    ...shortcut,
    msPerRun: time(() => naive(corpus)),
    decision: "DISCARD",
  },
]);
console.log(`corpus: ${corpus.length} lab rows`);
