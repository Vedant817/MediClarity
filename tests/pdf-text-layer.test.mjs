// Tests for the in-house PDF text-layer extraction: a real PDF is generated,
// read back, and classified as usable or not. Nothing here is a vendor call.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { jsPDF } from "jspdf";

import { extractPdfTextLayer } from "../src/lib/pdf-text-layer.ts";

function textPdf(text, pages = 1) {
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  for (let page = 0; page < pages; page += 1) {
    if (page > 0) pdf.addPage();
    pdf.setFontSize(11);
    pdf.text(text, 40, 60, { maxWidth: 500 });
  }
  return new Uint8Array(pdf.output("arraybuffer"));
}

test("a born-digital PDF's own text is recovered", async () => {
  const sentence = "Hemoglobin 13.2 g/dL reference 12.0 to 15.5";
  const paragraph = `${sentence}. Platelets 245 10^3/uL reference 150 to 410. Creatinine 0.9 mg/dL reference 0.7 to 1.3.`;
  const result = await extractPdfTextLayer(textPdf(paragraph));
  assert.equal(result.usable, true);
  assert.equal(result.pages, 1);
  assert.match(result.text, /Hemoglobin 13\.2 g\/dL/);
  assert.ok(result.charsPerPage >= 120);
});

test("a nearly empty PDF is not usable, so OCR still runs", async () => {
  const result = await extractPdfTextLayer(textPdf("x"));
  assert.equal(result.usable, false);
  assert.ok(result.charsPerPage < 120);
});

test("the threshold is explicit and the page count is reported", async () => {
  const result = await extractPdfTextLayer(textPdf("a".repeat(400), 3));
  assert.equal(result.pages, 3);
  assert.equal(result.usable, true);
  assert.ok(result.charsPerPage > 120);
  const strict = await extractPdfTextLayer(textPdf("a".repeat(400), 3), {
    minCharsPerPage: 10_000,
  });
  assert.equal(strict.usable, false);
});

test("garbage never throws and never looks usable", async () => {
  for (const bytes of [
    new Uint8Array(),
    new Uint8Array([1, 2, 3]),
    new TextEncoder().encode("not a pdf at all ".repeat(200)),
  ]) {
    const result = await extractPdfTextLayer(bytes);
    assert.equal(result.usable, false);
    assert.equal(result.text, "");
  }
});

test("property: whatever short ASCII line is put in comes back", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.stringMatching(/^[A-Za-z0-9 .]{1,40}$/).filter((value) => value.trim().length > 3),
      async (line) => {
        const result = await extractPdfTextLayer(textPdf(line));
        const normalized = (value) => value.replace(/\s+/g, " ").trim();
        assert.ok(normalized(result.text).includes(normalized(line)), `${line} -> ${result.text}`);
      },
    ),
    { numRuns: 5 },
  );
});
