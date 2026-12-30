// Model comparison: which Groq model is best balanced for extraction?
//
//   node --experimental-strip-types tests/benchmarks/model-comparison.mjs
//
// Runs the real extraction path on every gold report for each available model,
// scores the pinned canonical names and the exact row count, and measures
// latency. A model is only adopted if it beats the current one on accuracy AND
// speed. Reads keys from .env; never prints them.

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

const CURRENT = process.env.GROQ_EXTRACT_MODEL ?? "openai/gpt-oss-20b";
const CANDIDATES = ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"];

const dataset = JSON.parse(readFileSync("eval/dataset/ground-truth.json", "utf8"));
const files = readdirSync("eval/dataset/files").filter((name) => name.endsWith(".txt"));

const rows = [];
for (const model of CANDIDATES) {
  process.env.GROQ_EXTRACT_MODEL = model;
  let pinnedFound = 0;
  let pinnedTotal = 0;
  let expectedRows = 0;
  let extractedRows = 0;
  let exactCountFiles = 0;
  let failures = 0;
  const started = performance.now();
  for (const file of files) {
    const text = readFileSync(join("eval/dataset/files", file), "utf8");
    const truth = dataset.reports[file] ?? [];
    const pinned = truth.filter((row) => row.expect?.canonicalName);
    expectedRows += truth.length;
    const extracted = await extractStructuredLabs(text, {});
    if (extracted.length === 0) failures += 1;
    const normalized = extracted.map((lab) => normalizeLab({ ...lab, value: Number(lab.value) }));
    extractedRows += normalized.length;
    if (normalized.length === truth.length) exactCountFiles += 1;
    for (const row of pinned) {
      pinnedTotal += 1;
      if (normalized.some((lab) => lab.canonicalName === row.expect.canonicalName))
        pinnedFound += 1;
    }
  }
  const elapsed = performance.now() - started;
  rows.push({
    model,
    current: model === CURRENT ? "current" : "",
    "pinned names": `${pinnedFound}/${pinnedTotal}`,
    "exact-count files": `${exactCountFiles}/${files.length}`,
    rows: `${extractedRows}/${expectedRows}`,
    "total ms": Math.round(elapsed),
    "ms/report": Math.round(elapsed / files.length),
    failures,
  });
}
process.env.GROQ_EXTRACT_MODEL = CURRENT;
console.table(rows);
