// Lag inventory: measure the runnable provider paths and their in-house
// counterparts so a replacement is only chosen when it wins on accuracy AND
// speed.
//
//   node --experimental-strip-types scripts/lag-inventory.mjs
//
// Reads keys from .env through the sanctioned loader; never prints them.

import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");
delete process.env.ALLOW_DEVELOPMENT_FIXTURES;

import { readFileSync } from "node:fs";
import { getLLM } from "../../src/lib/llm.ts";
import { extractStructuredLabs } from "../../src/lib/lab-extraction.ts";
import { normalizeLabs } from "../../src/lib/labs.ts";
import { templateSummary } from "../../src/lib/summary-guard.ts";
import { matchLabelSignals } from "../../src/lib/medication-interactions.ts";

const reportPath = "eval/dataset/files/gold-renal-01.txt";
const reportText = readFileSync(reportPath, "utf8").slice(0, 12_000);

async function time(label, fn) {
  const start = performance.now();
  let outcome = "ok";
  let detail = "";
  try {
    const value = await fn();
    detail = typeof value === "string" ? value.slice(0, 60) : "";
  } catch (error) {
    outcome = "failed";
    detail = String(error?.message ?? error).slice(0, 120);
  }
  return { label, outcome, ms: Math.round(performance.now() - start), detail };
}

const rows = [];

// LLM summary vs the deterministic template summary on the same text.
const templateLabs = normalizeLabs([
  { test: "Creatinine", value: 1.9, unit: "mg/dL", refMin: 0.7, refMax: 1.3 },
  { test: "eGFR", value: 38, unit: "mL/min", refMin: 60, refMax: 120 },
]);
rows.push({
  feature: "summary",
  path: "template (in-house)",
  ...(await time("template", async () => templateSummary(templateLabs))),
});
rows.push({
  feature: "summary",
  path: "Groq LLM",
  ...(await time("groq", async () =>
    String(
      (
        await getLLM("summary").invoke(
          `Summarize these results in two sentences, information only, no diagnosis:\n${reportText.slice(0, 3000)}`,
        )
      ).content,
    ),
  )),
});

// LLM extraction vs the deterministic mapper on the same report.
rows.push({
  feature: "extraction",
  path: "Groq LLM over OCR text",
  ...(await time("extract", async () => {
    const labs = await extractStructuredLabs(reportText, {});
    return `${labs.length} rows`;
  })),
});
rows.push({
  feature: "extraction",
  path: "deterministic mapper (gold rows)",
  ...(await time("mapper", async () => {
    const labs = normalizeLabs([
      { test: "Creatinine", value: 1.9, unit: "mg/dL" },
      { test: "eGFR", value: 38, unit: "mL/min" },
      { test: "Urea", value: 52, unit: "mg/dL" },
    ]);
    return `${labs.length} rows`;
  })),
});

// OpenFDA label lookup (network) vs the local matcher over supplied text.
rows.push({
  feature: "medication labels",
  path: "OpenFDA API",
  ...(await time("openfda", async () => {
    const response = await fetch(
      "https://api.fda.gov/drug/label.json?search=openfda.brand_name:%22metformin%22&limit=1",
      { signal: AbortSignal.timeout(8000) },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    return `${payload.results?.length ?? 0} label`;
  })),
});
rows.push({
  feature: "medication labels",
  path: "local matcher (in-house)",
  ...(await time(
    "matcher",
    async () =>
      `${
        matchLabelSignals(
          [
            { id: "a", name: "Metformin" },
            { id: "b", name: "Warfarin" },
          ],
          new Map([["a", "WARFARIN may increase bleeding risk."]]),
        ).length
      } signals`,
  )),
});

console.table(rows.map(({ label, ...rest }) => rest));
