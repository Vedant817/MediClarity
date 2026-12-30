// Self-hosted extraction benchmark (Goal 2/7 gap B).
//
//   npm run bench:ollama
//
// Runs the REAL extraction path (extractStructuredLabs via getLLM) against a
// local Ollama model on the frozen dev golden set (eval/dataset), scored the
// same way as bench:models (pinned canonical names, exact row counts), so
// local numbers are comparable to the hosted Groq numbers recorded in
// docs/research/FEATURES.md (gpt-oss-120b: 23/23 pinned, 7/7 files, 55/55
// rows, 9.1 s/report). No PHI leaves this machine: Ollama is loopback-only
// and the inputs are the synthetic dev reports.
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");
delete process.env.ALLOW_DEVELOPMENT_FIXTURES;
process.env.AI_PROVIDER = "ollama";

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extractStructuredLabs } from "../../src/lib/lab-extraction.ts";
import { normalizeLab } from "../../src/lib/labs.ts";

const CANDIDATES = [process.env.OLLAMA_MODEL ?? "qwen2.5:7b"];

const dataset = JSON.parse(readFileSync("eval/dataset/ground-truth.json", "utf8"));
const files = readdirSync("eval/dataset/files").filter((name) => name.endsWith(".txt"));

const rows = [];
for (const model of CANDIDATES) {
  process.env.OLLAMA_MODEL = model;
  // Warm-up (model load) untimed so per-report latency is steady-state.
  await extractStructuredLabs(readFileSync(join("eval/dataset/files", files[0]), "utf8"), {});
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
    model: `ollama/${model} (local)`,
    "pinned names": `${pinnedFound}/${pinnedTotal}`,
    "exact-count files": `${exactCountFiles}/${files.length}`,
    rows: `${extractedRows}/${expectedRows}`,
    "total ms": Math.round(elapsed),
    "ms/report": Math.round(elapsed / files.length),
    failures,
  });
}
console.table(rows);
