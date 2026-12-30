// Vendor OCR benchmark: Mistral OCR on the synthetic page image vs the
// in-house pdf.js text layer on the same text (and Tesseract's earlier score).
//
//   node --experimental-strip-types tests/benchmarks/vendor-ocr.mjs
//
// Reads the keys from .env through the sanctioned loader; never prints them.

import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");
// The benchmark must exercise the real vendor, never the fixture.
delete process.env.ALLOW_DEVELOPMENT_FIXTURES;

import { chromium } from "@playwright/test";
import { jsPDF } from "jspdf";
import { extractPdfTextLayer } from "../../src/lib/pdf-text-layer.ts";
import { runOcrFromBytes } from "../../src/lib/ocr.ts";

const GROUND_TRUTH = [
  "MediClarity Diagnostics",
  "Hemoglobin 13.2 g/dL 12.0 - 15.5",
  "Platelets 245 10^3/uL 150 - 410",
  "Creatinine 0.9 mg/dL 0.7 - 1.3",
  "HbA1c 7.1 % 4.0 - 5.6",
].join("\n");

const normalize = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9.%/^]+/g, " ")
    .trim();
const tokens = (text) => normalize(text).split(" ").filter(Boolean);

function lcsLength(a, b) {
  let previous = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j += 1) {
      current[j] =
        a[i - 1] === b[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[b.length];
}

function score(text) {
  const truth = tokens(GROUND_TRUTH);
  const got = tokens(text ?? "");
  const common = lcsLength(truth, got);
  const precision = got.length ? common / got.length : 0;
  const recall = truth.length ? common / truth.length : 0;
  return {
    precision: Number(precision.toFixed(3)),
    recall: Number(recall.toFixed(3)),
    f1: Number(
      (precision + recall ? (2 * precision * recall) / (precision + recall) : 0).toFixed(3),
    ),
  };
}

// Render the page to PNG (the vendor's image input).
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

// The in-house path on the same text as a PDF.
const pdf = new jsPDF({ unit: "pt", format: "a4" });
pdf.setFontSize(12);
GROUND_TRUTH.split("\n").forEach((line, index) => pdf.text(line, 40, 60 + index * 20));
const layerStart = performance.now();
const layer = await extractPdfTextLayer(new Uint8Array(pdf.output("arraybuffer")));
const layerMs = performance.now() - layerStart;

// The vendor on the image.
let vendor = null;
let vendorMs = null;
let vendorText = "";
let vendorError = "";
try {
  const start = performance.now();
  const ocr = await runOcrFromBytes(png, "image", "report-page.png");
  vendorMs = performance.now() - start;
  vendorText = (ocr.pages ?? [])
    .map((p) => p.markdown || p.text || "")
    .join("\n\n")
    .trim();
  vendor = score(vendorText);
} catch (error) {
  vendorError = String(error?.message ?? error).slice(0, 200);
}

console.table([
  {
    path: "pdf.js text layer (PDF, in-house)",
    ...score(layer.text),
    latencyMs: Math.round(layerMs),
  },
  {
    path: "Mistral OCR (image, vendor)",
    ...(vendor ?? { precision: "-", recall: "-", f1: "-" }),
    latencyMs: vendorMs ? Math.round(vendorMs) : "-",
  },
]);
if (vendorError) console.log("vendor error:", vendorError);
if (vendorText) console.log("\nvendor text:\n" + vendorText.slice(0, 800));
