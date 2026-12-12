// LLM extraction benchmark: the Groq extraction path vs the deterministic
// mapper, on the same gold dataset.
//
//   node --experimental-strip-types tests/benchmarks/llm-extraction.mjs
//
// For each gold report: run the real LLM extraction over the OCR text,
// normalize the rows, and score the pinned canonical names and the row count
// against the ground truth. The deterministic baseline is the eval runner's
// measured result on the gold rows (1.0 precision/recall). Reads keys from .env
// through the sanctioned loader and never prints them.

import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");
delete process.env.ALLOW_DEVELOPMENT_FIXTURES;
// Synthetic dev-set benchmark only (no PHI): hosted Groq is the subject
// under measurement, so opt in explicitly - production PHI paths refuse
// hosted providers without this (gap B gate in llm.ts).
process.env.AI_PROVIDER = "groq";
process.env.ALLOW_HOSTED_PHI_LLM = "true";

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extractStructuredLabs } from "../../src/lib/lab-extraction.ts";
import { normalizeLab } from "../../src/lib/labs.ts";

const dataset = JSON.parse(readFileSync("eval/dataset/ground-truth.json", "utf8"));
const files = readdirSync("eval/dataset/files").filter((name) => name.endsWith(".txt"));

let pinnedTotal = 0;
let pinnedFound = 0;
let expectedRows = 0;
let extractedRows = 0;
let filesWithCountMatch = 0;
const rows = [];

const started = performance.now();
for (const file of files) {
  const text = readFileSync(join("eval/dataset/files", file), "utf8");
  const truth = dataset.reports[file] ?? [];
  const pinned = truth.filter((row) => row.expect?.canonicalName);
  expectedRows += truth.length;

  const extracted = await extractStructuredLabs(text, {});
  const normalized = extracted.map((lab) => normalizeLab({ ...lab, value: Number(lab.value) }));
  extractedRows += normalized.length;
  if (normalized.length === truth.length) filesWithCountMatch += 1;

  let found = 0;
  for (const row of pinned) {
    if (normalized.some((lab) => lab.canonicalName === row.expect.canonicalName)) found += 1;
  }
  pinnedTotal += pinned.length;
  pinnedFound += found;
  rows.push({
    file: file.replace(/^gold-|\.txt$/g, ""),
    expected: truth.length,
    extracted: normalized.length,
    pinned: `${found}/${pinned.length}`,
  });
}

console.table(rows);
const elapsed = Math.round(performance.now() - started);
console.table([
  {
    approach: "deterministic mapper on gold rows (eval)",
    "pinned names": "all (eval passes at F1 1.0)",
    "row count match": "yes",
    latency: "ms",
  },
  {
    approach: "LLM extraction (Groq) over OCR text",
    "pinned names": `${pinnedFound}/${pinnedTotal}`,
    "row count match": `${filesWithCountMatch}/${files.length} files`,
    latency: `${(elapsed / 1000).toFixed(1)}s total`,
  },
]);
console.log(`rows: expected ${expectedRows}, extracted ${extractedRows}`);
