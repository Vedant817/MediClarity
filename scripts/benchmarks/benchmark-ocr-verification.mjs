// OCR verification benchmark: does the confusable-character check catch the
// tokens Tesseract got wrong on the synthetic report page?
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-ocr-verification.mjs
//
// Ground truth is the page's own text. A ground-truth token counts as corrupted
// when it is absent from the OCR output; it is "caught" when a flagged OCR token
// is within edit distance 2 of it.

import { chromium } from "@playwright/test";
import { createWorker } from "tesseract.js";
import { suspectNumericTokens } from "../../src/lib/ocr-verification.ts";

const GROUND_TRUTH = [
  "MediClarity Diagnostics",
  "Hemoglobin 13.2 g/dL 12.0 - 15.5",
  "Platelets 245 10^3/uL 150 - 410",
  "Creatinine 0.9 mg/dL 0.7 - 1.3",
  "HbA1c 7.1 % 4.0 - 5.6",
].join("\n");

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

const worker = await createWorker("eng");
const { data } = await worker.recognize(png);
await worker.terminate();

const tokens = (text) => text.match(/[A-Za-z0-9.^%/]+/g) ?? [];
const ocrTokens = tokens(data.text);
const ocrSet = new Set(ocrTokens);
const corrupted = tokens(GROUND_TRUTH).filter((token) => !ocrSet.has(token));
const flagged = suspectNumericTokens(data.text);
const flaggedTokens = flagged.map((item) => item.token);

function distance(a, b) {
  const rows = a.length + 1;
  const columns = b.length + 1;
  let previous = Array.from({ length: columns }, (_, index) => index);
  for (let i = 1; i < rows; i += 1) {
    const current = [i];
    for (let j = 1; j < columns; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[columns - 1];
}

const caught = corrupted.filter((truth) =>
  flaggedTokens.some((token) => distance(truth, token) <= 2),
);

console.table([
  {
    approach: "no verification",
    corrupted: corrupted.length,
    caught: 0,
    "flagged tokens": 0,
    decision: "DISCARD",
  },
  {
    approach: "confusable-character check",
    corrupted: corrupted.length,
    caught: caught.length,
    "flagged tokens": flaggedTokens.length,
    decision: "KEEP as advisory",
  },
]);
console.log("corrupted:", corrupted.join(", "));
console.log("flagged:", flaggedTokens.join(", "));
console.log("caught:", caught.join(", ") || "none");
