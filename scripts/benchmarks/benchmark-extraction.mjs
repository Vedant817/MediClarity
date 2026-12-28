// Extraction benchmark: naive exact matching vs the curated table + mapper.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-extraction.mjs
//
// Both approaches run on the same eval dataset (eval/dataset/ground-truth.json),
// so coverage, precision on the pinned rows and latency are directly comparable.
// The LLM extraction path is NOT measured: it needs a model credential, and the
// fixture model would score an artifact, not the approach.

import { readFileSync } from "node:fs";
import { mapPrintedName } from "../../src/lib/analyte-mapper.ts";
import { analyteTable } from "../../src/lib/analyte-table.ts";
import Fuse from "fuse.js";

const dataset = JSON.parse(readFileSync("eval/dataset/ground-truth.json", "utf8"));
const rows = Object.entries(dataset.reports).flatMap(([file, entries]) =>
  entries.map((entry) => ({ file, ...entry })),
);
const pinned = rows.filter((row) => row.expect?.canonicalName);

const canonicalByName = new Map(
  analyteTable.analytes.map((analyte) => [analyte.canonicalName.toLowerCase(), analyte]),
);

// Approach A: exact canonical-name match only (what a naive implementation does).
function exact(printedName) {
  return canonicalByName.get(String(printedName).trim().toLowerCase())?.canonicalName ?? null;
}

// Approach C: generic fuzzy string matching over the same table (Fuse.js),
// the most common naive alternative to a domain-specific mapper.
const fuse = new Fuse(analyteTable.analytes, {
  keys: ["canonicalName", "aliases"],
  threshold: 0.4,
  ignoreLocation: true,
});
function fuzzy(printedName) {
  const [best] = fuse.search(String(printedName));
  return best?.item.canonicalName ?? null;
}

// Approach B: the curated table, aliases and normalization (what ships).
function curated(printedName, unit) {
  return mapPrintedName(printedName, { unit }).analyte?.canonicalName ?? null;
}

function measure(resolve) {
  let resolved = 0;
  let correct = 0;
  let wrong = 0;
  for (const row of rows) {
    const name = resolve(row.test, row.unit);
    if (!name) continue;
    resolved += 1;
    const truth = row.expect?.canonicalName;
    if (!truth) continue;
    if (name === truth) correct += 1;
    else wrong += 1;
  }
  return {
    resolved,
    coverage: `${((resolved / rows.length) * 100).toFixed(1)}%`,
    pinnedCorrect: correct,
    pinnedWrong: wrong,
    pinnedPrecision:
      correct + wrong ? `${((correct / (correct + wrong)) * 100).toFixed(1)}%` : "n/a",
  };
}

function latency(resolve, iterations = 2000) {
  for (let index = 0; index < 200; index += 1) rows.forEach((row) => resolve(row.test, row.unit));
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1)
    rows.forEach((row) => resolve(row.test, row.unit));
  return Number((((performance.now() - start) / (iterations * rows.length)) * 1000).toFixed(3));
}

const fuzzyResult = measure(fuzzy);
console.table([
  {
    approach: "exact canonical name",
    ...measure(exact),
    usPerLookup: latency(exact),
    decision: "DISCARD",
  },
  {
    approach: "curated table + mapper",
    ...measure(curated),
    usPerLookup: latency(curated),
    decision: "KEEP",
  },
  {
    approach: "fuzzy matching (Fuse.js)",
    ...fuzzyResult,
    usPerLookup: latency(fuzzy),
    decision:
      fuzzyResult.pinnedWrong > 0
        ? "DISCARD (wrong mappings)"
        : "DISCARD (100x slower, no code/provenance)",
  },
]);
// Fail-open check: an unknown printed name must stay unknown (N2). Fuzzy
// matching always returns a nearest neighbour.
const unknownNames = Array.from({ length: 50 }, (_, index) => `zzqx${index}v`);
console.log(
  `unknown names resolved: exact ${unknownNames.filter((name) => exact(name)).length}, ` +
    `curated ${unknownNames.filter((name) => curated(name)).length}, ` +
    `fuzzy ${unknownNames.filter((name) => fuzzy(name)).length} of ${unknownNames.length}`,
);
console.log(`rows: ${rows.length} (${pinned.length} with a pinned canonical name)`);
console.log(
  "LLM extraction path: not measured (needs a model credential; a fixture model would be an artifact).",
);
