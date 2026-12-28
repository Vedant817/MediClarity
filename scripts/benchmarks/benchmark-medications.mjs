// Medications benchmark: normalized whole-word matching vs the naive
// lowercase substring match.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-medications.mjs
//
// Generated pairs: a label mentions another medication by its base name while
// the recorded name carries a dose or salt (naive misses), and a label contains
// a medication name inside an unrelated word (naive false-positives).

import fc from "fast-check";
import { matchLabelSignals, normalizeDrugName } from "../../src/lib/medication-interactions.ts";

const BASE_NAMES = ["Metformin", "Atorvastatin", "Aspirin", "Warfarin", "Iron", "Heparin"];
const DECORATIONS = ["", " 500mg", " calcium", " (HCl)", " sodium"];

// The previous implementation: lowercase substring against the label.
function naiveSignals(medications, labels) {
  const signals = [];
  for (const medication of medications) {
    const text = (labels.get(medication.id) ?? "").toLowerCase();
    for (const other of medications) {
      if (other.id === medication.id) continue;
      if (text.includes(other.name.toLowerCase())) {
        signals.push([medication.name, other.name].sort().join("|"));
      }
    }
  }
  return new Set(signals);
}

const scenario = fc.record({
  index: fc.integer({ min: 0, max: BASE_NAMES.length - 1 }),
  otherIndex: fc.integer({ min: 0, max: BASE_NAMES.length - 1 }),
  decoration: fc.constantFrom(...DECORATIONS),
  distractor: fc.boolean(),
});

// Deterministic generation (seeded PRNG): CI ratchet failures must be
// reproducible run-to-run, which fc.sample's random seed cannot promise
// (Tech recheck R3). Same parameter spaces as the fc.record above.
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261213);
void scenario;
const rawScenarios = Array.from({ length: 50 }, () => ({
  index: Math.floor(rng() * BASE_NAMES.length),
  otherIndex: Math.floor(rng() * BASE_NAMES.length),
  decoration: DECORATIONS[Math.floor(rng() * DECORATIONS.length)],
  distractor: rng() < 0.5,
}));
const scenarios = rawScenarios.map((item, position) => {
  const base = BASE_NAMES[item.index];
  const other = BASE_NAMES[(item.otherIndex + item.index + 1) % BASE_NAMES.length];
  // The *mentioned* drug carries the decoration: a label says
  // "ATORVASTATIN" while the record says "Atorvastatin calcium".
  const medications = [
    { id: `a${position}`, name: base },
    { id: `b${position}`, name: `${other}${item.decoration}` },
  ];
  // The distractor contains the drug name only inside a longer word
  // ("Iron" inside "Environmental").
  const label = item.distractor
    ? `Environmental exposure notes for this product.`
    : `${other.toUpperCase()} HYDROCHLORIDE may interact with this product.`;
  return { medications, labels: new Map([[`a${position}`, label]]) };
});

let naivePlanted = 0;
let normalizedPlanted = 0;
let plantedTotal = 0;
let naiveFalsePositives = 0;
let normalizedFalsePositives = 0;

for (const { medications, labels } of scenarios) {
  const [self, other] = medications;
  const planted =
    normalizeDrugName(self.name) === normalizeDrugName(other.name)
      ? null
      : [self.name, other.name].sort().join("|");
  const isDistractor = labels.get(self.id).startsWith("Environmental");
  const naive = naiveSignals(medications, labels);
  const normalized = new Set(
    matchLabelSignals(medications, labels).map((signal) =>
      signal.medicines.slice().sort().join("|"),
    ),
  );
  if (planted && !isDistractor) {
    plantedTotal += 1;
    if (naive.has(planted)) naivePlanted += 1;
    if (normalized.has(planted)) normalizedPlanted += 1;
  }
  if (isDistractor) {
    if (naive.size > 0) naiveFalsePositives += 1;
    if (normalized.size > 0) normalizedFalsePositives += 1;
  }
}

function time(fn, iterations = 2000) {
  for (let index = 0; index < 200; index += 1) fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn();
  return Number((((performance.now() - start) / iterations) * 1000).toFixed(2));
}

console.table([
  {
    approach: "lowercase substring (previous)",
    "planted pairs found": naivePlanted,
    "false positives": naiveFalsePositives,
    usPerRun: time(() =>
      scenarios.forEach(({ medications, labels }) => naiveSignals(medications, labels)),
    ),
    decision: "DISCARD",
  },
  {
    approach: "normalized whole-word (in-house)",
    "planted pairs found": normalizedPlanted,
    "false positives": normalizedFalsePositives,
    usPerRun: time(() =>
      scenarios.forEach(({ medications, labels }) => matchLabelSignals(medications, labels)),
    ),
    decision: "KEEP",
  },
]);
console.log(`scenarios: ${scenarios.length}`);

if (process.argv.includes("--ratchet")) {
  if (normalizedPlanted < plantedTotal || normalizedFalsePositives > 0) {
    console.error(
      `MEDS MATCHER RATCHET FAIL: planted ${normalizedPlanted}/${plantedTotal}, false positives ${normalizedFalsePositives}`,
    );
    process.exit(1);
  }
  console.log(
    `MEDS MATCHER RATCHET PASS (${normalizedPlanted}/${plantedTotal} planted, 0 false positives)`,
  );
}
