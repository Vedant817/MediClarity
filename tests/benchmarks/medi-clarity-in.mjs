// MediClarity-IN benchmark scorer (Goal 3/7 suite 1).
//
//   node --experimental-strip-types tests/benchmarks/medi-clarity-in.mjs [--stage text,normalize] [--ratchet] [--limit N] [--out results.json]
//
// Stages (each reported separately, each honest about what it ran):
//   text      born-digital PDFs -> pdf.js text layer -> token/row scoring
//   ocr       image twins -> RapidOCR sidecar (local venv; skipped loudly if absent)
//   llm       extracted text -> extractStructuredLabs (local Ollama) -> normalize -> per-field scoring
//   normalize GT printed rows -> normalizeLab (deterministic; CI-runnable)
//
// Metrics per input type: name/value/unit/range/flag precision-recall-F1,
// numeric exact-match, digit-error rate, invented values/ranges/codes
// (must be zero), LOINC precision (curated or MC-UNMAPPED only).
// --ratchet: born-digital text F1 >= 0.99, normalize invented = 0,
// normalize flag accuracy = 1 - exits non-zero below thresholds.
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");
delete process.env.ALLOW_DEVELOPMENT_FIXTURES;

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractPdfTextLayer } from "../../src/lib/pdf-text-layer.ts";
import { extractStructuredLabs } from "../../src/lib/lab-extraction.ts";
import { normalizeLab, normalizeLabs } from "../../src/lib/labs.ts";
import { analyteTable } from "../../src/lib/analyte-table.ts";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split("=")[1];
  const idx = args.indexOf(`--${name}`);
  if (idx !== -1) {
    const next = args[idx + 1];
    return next && !next.startsWith("--") ? next : true;
  }
  return dflt;
};
const STAGES = String(opt("stage", "text,normalize")).split(",");
const LIMIT = Number(opt("limit", 0)) || 0;
const OUT = opt("out", "");
const RATCHET = args.includes("--ratchet");
const PYTHON =
  process.env.MEDI_IN_PYTHON ||
  "C:\\Users\\vedan\\AppData\\Local\\Temp\\opencode\\ml-venv\\Scripts\\python.exe";

const gt = JSON.parse(readFileSync("eval/heldout/ground-truth.json", "utf8"));
const manifest = JSON.parse(readFileSync("eval/heldout/manifest.json", "utf8"));
const metaByFile = Object.fromEntries(
  manifest.files.map((f) => [f.file, { ...f, rows: gt.reports[f.file] ?? [] }]),
);
const curated = new Set(analyteTable.analytes.map((a) => a.loinc).filter(Boolean));
let entries = Object.entries(metaByFile);
if (LIMIT > 0) entries = entries.slice(0, LIMIT);

const normName = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase();
const numEq = (a, b) =>
  Math.abs(Number(a) - Number(b)) <= Math.max(0.05, Math.abs(Number(b)) * 0.01);

function valueInText(text, value) {
  // Numeric-token match: printed renderings vary ("-93.0" vs GT -93,
  // "10^3" exponents stay attached to units), so compare parsed numbers
  // with the scorer tolerance instead of raw substrings/regex boundaries.
  const tokens = text.match(/-?\d+(?:\.\d+)?/g) ?? [];
  return tokens.some((t) => numEq(Number(t), Number(value)));
}

/**
 * Strict-row match within a small line window: name, value and unit must
 * co-occur within 3 consecutive extracted lines. Document-wide substring
 * matching credits values/units borrowed from sibling rows (LDL inside
 * VLDL, shared units) - that inflated earlier screening numbers.
 */
function rowInWindow(text, row) {
  const lines = text.toLowerCase().split("\n");
  const valueOkIn = (chunk) => valueInText(chunk, row.value);
  for (let i = 0; i < lines.length; i++) {
    const window = lines.slice(i, i + 3).join(" ");
    if (
      window.includes(row.test.toLowerCase()) &&
      valueOkIn(window) &&
      (!row.unit || window.includes(row.unit.toLowerCase()))
    ) {
      return true;
    }
  }
  return false;
}

function emptyAgg() {
  return {
    reports: 0,
    rowsExpected: 0,
    rowsMatched: 0,
    valueExact: 0,
    unitOk: 0,
    rangeOk: 0,
    rangeScored: 0,
    flagOk: 0,
    flagScored: 0,
    invented: 0,
    inventedRanges: 0,
    badCodes: 0,
    digitErrors: 0,
    ms: [],
    inventedMeasurable: false,
    unitScored: 0,
    patientFound: 0,
    dateFound: 0,
    patientMeasurable: false,
  };
}

function scoreExtracted(truthRows, normalized) {
  const agg = emptyAgg();
  agg.rowsExpected = truthRows.length;
  const used = new Set();
  const matches = [];
  for (const truth of truthRows) {
    const idx = normalized.findIndex(
      (lab, i) => !used.has(i) && normName(lab.test) === normName(truth.test),
    );
    if (idx === -1) continue;
    used.add(idx);
    matches.push({ truth, actual: normalized[idx] });
  }
  agg.rowsMatched = matches.length;
  for (const { truth, actual } of matches) {
    // Compare against the normalization of the printed row itself so unit
    // conversions are scored consistently (same convention as dev eval).
    const expected = normalizeLab(
      { ...truth, value: Number(truth.value) },
      new Date("2026-09-01T00:00:00.000Z"),
    );
    if (numEq(actual.value, expected.value)) agg.valueExact += 1;
    else agg.digitErrors += 1;
    if (expected.unit) {
      agg.unitScored += 1;
      if ((actual.unit ?? null) === (expected.unit ?? null)) agg.unitOk += 1;
    }
    if (truth.refMin !== null && truth.refMin !== undefined) {
      agg.rangeScored += 1;
      // Compare normalized-to-normalized (unit conversions apply to both).
      if (
        numEq(actual.refMin ?? Number.NaN, expected.refMin ?? Number.NaN) &&
        numEq(actual.refMax ?? Number.NaN, expected.refMax ?? Number.NaN)
      ) {
        agg.rangeOk += 1;
      }
    }
    agg.flagScored += 1;
    if (actual.flag === truth.flag) agg.flagOk += 1;
    if (actual.loinc && !curated.has(actual.loinc)) agg.badCodes += 1;
    if (!actual.loinc && actual.localCode && !/^MC-UNMAPPED-/.test(actual.localCode))
      agg.badCodes += 1;
  }
  agg.inventedMeasurable = true;
  agg.invented = normalized.length - matches.length;
  for (const lab of normalized) {
    const truth = truthRows.find((r) => normName(r.test) === normName(lab.test));
    if (
      truth &&
      (truth.refMin === null || truth.refMin === undefined) &&
      lab.referenceRangeSource === "lab_provided"
    ) {
      agg.inventedRanges += 1;
    }
  }
  return agg;
}

function mergeAgg(into, from) {
  for (const k of [
    "reports",
    "rowsExpected",
    "rowsMatched",
    "valueExact",
    "unitOk",
    "rangeOk",
    "rangeScored",
    "flagOk",
    "flagScored",
    "invented",
    "inventedRanges",
    "badCodes",
    "digitErrors",
    "unitScored",
    "patientFound",
    "dateFound",
  ]) {
    into[k] += from[k];
  }
  into.ms.push(...from.ms);
  into.inventedMeasurable = into.inventedMeasurable || from.inventedMeasurable;
  into.patientMeasurable = into.patientMeasurable || from.patientMeasurable;
  return into;
}

function summarize(agg) {
  const recall = agg.rowsExpected > 0 ? agg.rowsMatched / agg.rowsExpected : 0;
  // Text/OCR stages extract no rows, so precision (and hence F1 as a
  // harmonic mean) is unmeasurable there - report precision null and
  // f1 = strict-row recall, labeled as such in docs. Normalize/LLM
  // stages measure invention directly.
  const precision = agg.inventedMeasurable
    ? agg.rowsMatched + agg.invented > 0
      ? agg.rowsMatched / (agg.rowsMatched + agg.invented)
      : 0
    : null;
  const f1 =
    precision === null
      ? recall
      : precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : 0;
  const sorted = [...agg.ms].sort((a, b) => a - b);
  const p95 = sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
    : null;
  return {
    reports: agg.reports,
    precision: precision === null ? null : +precision.toFixed(4),
    recall: +recall.toFixed(4),
    f1: +f1.toFixed(4),
    valueExactRate: agg.rowsMatched ? +(agg.valueExact / agg.rowsMatched).toFixed(4) : null,
    digitErrorRate: agg.rowsMatched ? +(agg.digitErrors / agg.rowsMatched).toFixed(4) : null,
    unitAccuracy: agg.unitScored ? +(agg.unitOk / agg.unitScored).toFixed(4) : null,
    rangeFidelity: agg.rangeScored ? +(agg.rangeOk / agg.rangeScored).toFixed(4) : null,
    flagAccuracy: agg.flagScored ? +(agg.flagOk / agg.flagScored).toFixed(4) : null,
    patientRecall:
      agg.patientMeasurable && agg.reports ? +(agg.patientFound / agg.reports).toFixed(4) : null,
    dateRecall:
      agg.patientMeasurable && agg.reports ? +(agg.dateFound / agg.reports).toFixed(4) : null,
    invented: agg.invented,
    inventedRanges: agg.inventedRanges,
    badCodes: agg.badCodes,
    p95Ms: p95 ? Math.round(p95) : null,
  };
}

const results = { stages: {}, ranAt: new Date().toISOString(), reports: entries.length };

// ---- normalize stage (GT printed rows -> normalizeLab) ----
if (STAGES.includes("normalize")) {
  const byType = {};
  for (const [file, meta] of entries) {
    const agg = scoreExtracted(
      meta.rows,
      normalizeLabs(
        meta.rows.map((r) => ({ ...r, value: Number(r.value) })),
        new Date("2026-09-01T00:00:00.000Z"),
      ),
    );
    agg.reports = 1;
    byType[meta.inputType] = mergeAgg(byType[meta.inputType] ?? emptyAgg(), agg);
  }
  results.stages.normalize = Object.fromEntries(
    Object.entries(byType).map(([t, a]) => [t, summarize(a)]),
  );
}

// ---- text stage (born-digital pdf.js token/row scoring) ----
if (STAGES.includes("text")) {
  const byType = {};
  for (const [file, meta] of entries) {
    if (meta.inputType !== "born_digital") continue;
    const started = performance.now();
    const layer = await extractPdfTextLayer(new Uint8Array(readFileSync(file)));
    const text = layer.text.toLowerCase();
    const agg = emptyAgg();
    agg.reports = 1;
    agg.rowsExpected = meta.rows.length;
    for (const row of meta.rows) {
      const strict = rowInWindow(text, row);
      if (strict) agg.rowsMatched += 1;
      if (strict) agg.valueExact += 1;
      if (row.unit) {
        agg.unitScored += 1;
        if (strict) agg.unitOk += 1;
      }
    }
    agg.patientMeasurable = true;
    agg.patientFound = text.includes(meta.patient.name.toLowerCase()) ? 1 : 0;
    agg.dateFound = text.includes(meta.patient.date.toLowerCase()) ? 1 : 0;
    agg.ms = [performance.now() - started];
    byType[meta.inputType] = mergeAgg(byType[meta.inputType] ?? emptyAgg(), agg);
  }
  results.stages.text = Object.fromEntries(
    Object.entries(byType).map(([t, a]) => [t, summarize(a)]),
  );
}

// ---- ocr stage (RapidOCR sidecar on image twins) ----
if (STAGES.includes("ocr")) {
  if (!existsSync(PYTHON)) {
    results.stages.ocr = "not run (ml venv python not found at " + PYTHON + ")";
  } else {
    const imageFiles = [];
    for (const [file, meta] of entries) {
      if (meta.inputType === "born_digital") continue;
      const png = file.replace(/\.(pdf|jpg)$/i, "");
      if (meta.inputType === "multipage") {
        imageFiles.push(`${png}-p1.png`, `${png}-p2.png`);
      } else if (meta.inputType === "scanned") {
        imageFiles.push(`${png}.png`);
      } else {
        imageFiles.push(file);
      }
    }
    const present = imageFiles.filter((f) => existsSync(f));
    const out = execFileSync(PYTHON, ["scripts/benchmarks/ocr_sidecar.py", ...present], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    const ocrByFile = {};
    for (const line of out.split("\n")) {
      if (!line.trim()) continue;
      const rec = JSON.parse(line);
      ocrByFile[rec.file.replaceAll("\\", "/")] = rec;
    }
    const byType = {};
    for (const [file, meta] of entries) {
      if (meta.inputType === "born_digital") continue;
      const png = file.replace(/\.(pdf|jpg)$/i, "");
      const parts =
        meta.inputType === "multipage"
          ? [`${png}-p1.png`, `${png}-p2.png`]
          : [meta.inputType === "scanned" ? `${png}.png` : file];
      const text = parts
        .map((p) => ocrByFile[p.replaceAll("\\", "/")]?.text ?? "")
        .join("\n")
        .toLowerCase();
      const ms = parts.reduce((n, p) => n + (ocrByFile[p.replaceAll("\\", "/")]?.ms ?? 0), 0);
      const agg = emptyAgg();
      agg.reports = 1;
      agg.rowsExpected = meta.rows.length;
      agg.patientMeasurable = true;
      agg.patientFound = text.includes(meta.patient.name.toLowerCase()) ? 1 : 0;
      agg.dateFound = text.includes(meta.patient.date.toLowerCase()) ? 1 : 0;
      agg.ms = [ms];
      for (const row of meta.rows) {
        if (rowInWindow(text, row)) {
          agg.rowsMatched += 1;
          agg.valueExact += 1;
          if (row.unit) agg.unitOk += 1;
        }
        if (row.unit) agg.unitScored += 1;
      }
      byType[meta.inputType] = mergeAgg(byType[meta.inputType] ?? emptyAgg(), agg);
    }
    results.stages.ocr = Object.fromEntries(
      Object.entries(byType).map(([t, a]) => [t, summarize(a)]),
    );
  }
}

// ---- llm stage (local Ollama via extractStructuredLabs) ----
if (STAGES.includes("llm")) {
  const byType = {};
  for (const [file, meta] of entries) {
    let text = "";
    if (meta.inputType === "born_digital") {
      const layer = await extractPdfTextLayer(readFileSync(file));
      text = layer.text;
    } else {
      results.stages.llm = "partial: born-digital only without ocr stage text";
      continue;
    }
    const started = performance.now();
    const extracted = await extractStructuredLabs(text, {});
    const normalized = extracted.map((lab) => normalizeLab({ ...lab, value: Number(lab.value) }));
    const agg = scoreExtracted(meta.rows, normalized);
    agg.reports = 1;
    agg.ms = [performance.now() - started];
    byType[meta.inputType] = mergeAgg(byType[meta.inputType] ?? emptyAgg(), agg);
  }
  results.stages.llm = Object.fromEntries(
    Object.entries(byType).map(([t, a]) => [t, summarize(a)]),
  );
}

console.log(JSON.stringify(results, null, 2));
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));

if (RATCHET) {
  const failures = [];
  // A requested stage that produced no data is a failure, never a pass.
  for (const stage of STAGES) {
    const data = results.stages[stage];
    if (!data || typeof data !== "object" || Object.keys(data).length === 0) {
      failures.push(`stage ${stage} produced no results`);
    }
  }
  const textStage = results.stages.text?.born_digital;
  if (textStage && textStage.f1 < 0.99)
    failures.push(`born-digital text F1 ${textStage.f1} < 0.99`);
  for (const [type, s] of Object.entries(results.stages.normalize ?? {})) {
    if (s.invented > 0 || s.inventedRanges > 0 || s.badCodes > 0) {
      failures.push(
        `${type} normalize invented/badCodes: ${s.invented}/${s.inventedRanges}/${s.badCodes}`,
      );
    }
    if (s.flagAccuracy !== null && s.flagAccuracy < 1)
      failures.push(`${type} normalize flagAccuracy ${s.flagAccuracy} < 1`);
    if (s.recall < 0.99) failures.push(`${type} normalize recall ${s.recall} < 0.99`);
    if (s.rangeFidelity !== null && s.rangeFidelity < 0.99)
      failures.push(`${type} normalize rangeFidelity ${s.rangeFidelity} < 0.99`);
  }
  if (failures.length) {
    console.error("RATCHET FAIL:\n" + failures.join("\n"));
    process.exit(1);
  }
  console.log("RATCHET PASS");
}
