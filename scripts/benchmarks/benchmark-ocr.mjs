// OCR benchmark: the open-source candidate vs the in-house text path.
//
//   node scripts/benchmarks/benchmark-ocr.mjs
//
// Renders the same synthetic lab page as (a) a PNG image and (b) a text PDF,
// then measures:
//   - Tesseract.js (WASM, free tier) on the image: token precision/recall/F1
//     against the ground truth and recognition latency.
//   - the in-house pdf.js text layer on the PDF: the same metrics.
// The vendor OCR (Mistral) cannot run without MISTRAL_API_KEY, so it is not
// measured here; the honest comparison is candidate vs in-house.

import { chromium } from "@playwright/test";
import { jsPDF } from "jspdf";
import { createWorker } from "tesseract.js";
import { extractPdfTextLayer } from "../../src/lib/pdf-text-layer.ts";

const GROUND_TRUTH = [
  "MediClarity Diagnostics",
  "Hemoglobin 13.2 g/dL 12.0 - 15.5",
  "Platelets 245 10^3/uL 150 - 410",
  "Creatinine 0.9 mg/dL 0.7 - 1.3",
  "HbA1c 7.1 % 4.0 - 5.6",
].join("\n");

function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.%/^]+/g, " ")
    .trim();
}

function tokens(text) {
  return normalize(text).split(" ").filter(Boolean);
}

function lcsLength(a, b) {
  const rows = a.length + 1;
  const columns = b.length + 1;
  let previous = new Uint16Array(columns);
  for (let i = 1; i < rows; i += 1) {
    const current = new Uint16Array(columns);
    for (let j = 1; j < columns; j += 1) {
      current[j] =
        a[i - 1] === b[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[columns - 1];
}

function score(ocrText) {
  const truth = tokens(GROUND_TRUTH);
  const got = tokens(ocrText);
  const common = lcsLength(truth, got);
  const precision = got.length ? common / got.length : 0;
  const recall = truth.length ? common / truth.length : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: Number(precision.toFixed(3)),
    recall: Number(recall.toFixed(3)),
    f1: Number(f1.toFixed(3)),
  };
}

// --- Render the page to PNG -------------------------------------------------
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 420 } });
await page.setContent(`
  <body style="margin:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111">
    <div style="padding:28px 32px;width:760px">
      <h1 style="font-size:20px;margin:0 0 18px">MediClarity Diagnostics</h1>
      ${GROUND_TRUTH.split("\n")
        .slice(1)
        .map((line) => `<p style="font-size:17px;line-height:1.6;margin:6px 0">${line}</p>`)
        .join("")}
    </div>
  </body>`);
const png = await page.screenshot({ type: "png", fullPage: true });
await browser.close();

// --- Candidate: Tesseract on the image --------------------------------------
const workerStart = performance.now();
const worker = await createWorker("eng");
const workerMs = performance.now() - workerStart;
const tessStart = performance.now();
const { data } = await worker.recognize(png);
const tessMs = performance.now() - tessStart;
await worker.terminate();

// --- In-house: pdf.js text layer on a text PDF ------------------------------
const pdf = new jsPDF({ unit: "pt", format: "a4" });
pdf.setFontSize(12);
GROUND_TRUTH.split("\n").forEach((line, index) => pdf.text(line, 40, 60 + index * 20));
const bytes = new Uint8Array(pdf.output("arraybuffer"));
const layerStart = performance.now();
const layer = await extractPdfTextLayer(bytes);
const layerMs = performance.now() - layerStart;

const rows = [
  {
    path: "tesseract.js (image)",
    ...score(data.text),
    latencyMs: Math.round(tessMs),
    extra: `worker init ${Math.round(workerMs)}ms, confidence ${data.confidence?.toFixed?.(1) ?? "n/a"}`,
  },
  {
    path: "pdf.js text layer (PDF)",
    ...score(layer.text),
    latencyMs: Math.round(layerMs),
    extra: `usable ${layer.usable}`,
  },
];
console.table(rows);
console.log("\ntesseract text:\n" + data.text.trim());
console.log("\npdf.js text:\n" + layer.text.trim());
