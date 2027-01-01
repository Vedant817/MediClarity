// RELIABILITY_AND_FEATURE_IMPLEMENTATION_PLAN §4.2/§4.3 regressions.
// R01: a number belonging to a different row must never ground a lab's
// value (audit: A=92, B=172 in the document; candidate A=172 matched
// "somewhere in the document"), and the grounding verdict must survive
// extraction + normalization so ungrounded rows cannot silently enter
// comparisons or carry a computed flag.
// R02: every physical PDF page needs an explicit disposition; a dense
// first page must not mask an image-only second page, and pages past
// the processing cap must be accounted for, never silently dropped.
import test from "node:test";
import assert from "node:assert/strict";
import { jsPDF } from "jspdf";
import { groundExtractedLabsToOcr } from "../src/server/llm/grounding.ts";
import { normalizeLab } from "../src/lib/labs.ts";
import { extractPdfTextLayer } from "../src/lib/pdf-text-layer.ts";

const OCR_TEXT = [
  "City Diagnostics Report",
  "Patient: Example Person",
  "Analyte A 92 mg/L 10-20",
  "Analyte B 172 mg/L 0-100",
  "End of report",
].join("\n");

const lab = (testName, value) => ({
  test: testName,
  value,
  unit: "mg/L",
  refMin: 10,
  refMax: 20,
  flag: "normal",
});

test("R01: a sibling row's value does not ground this row's value", () => {
  const [wrongRow] = groundExtractedLabsToOcr([lab("Analyte A", 172)], OCR_TEXT);
  assert.equal(wrongRow.valueGrounded, false, "B's 172 must not verify A");
  assert.ok(wrongRow.groundingFailures.includes("value"));
});

test("R01: an absent number is ungrounded; the correct number survives", () => {
  const [absent] = groundExtractedLabsToOcr([lab("Analyte A", 999)], OCR_TEXT);
  assert.equal(absent.valueGrounded, false);
  const [correct] = groundExtractedLabsToOcr([lab("Analyte A", 92)], OCR_TEXT);
  assert.equal(correct.valueGrounded, true);
});

test("R01: the verdict reaches normalization (unknown flag, no canonical value)", () => {
  const normalized = normalizeLab(
    {
      test: "Analyte A",
      value: 172,
      unit: "mg/L",
      refMin: 10,
      refMax: 20,
      flag: "normal",
      valueGrounded: false,
    },
    new Date("2026-12-01"),
  );
  assert.equal(normalized.valueGrounded, false);
  assert.equal(normalized.flag, "unknown");
  assert.equal(normalized.canonicalValue, undefined);
});

test("R01: a grounded row keeps its computed flag", () => {
  const normalized = normalizeLab(
    {
      test: "Creatinine, Serum",
      value: 1.9,
      unit: "mg/dL",
      refMin: 0.7,
      refMax: 1.3,
      flag: "normal",
      valueGrounded: true,
    },
    new Date("2026-12-01"),
  );
  assert.equal(normalized.valueGrounded, true);
  assert.equal(normalized.flag, "high");
});

function mixedPdf({ denseFirst = true, densePages = 1, totalPages = 2 } = {}) {
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  const dense =
    "Hemoglobin 13.2 g/dL reference 12.0 to 15.5. Platelets 245 x10^3/uL reference 150 to 410. Creatinine 0.9 mg/dL reference 0.7 to 1.3. ".repeat(
      2,
    );
  for (let page = 0; page < totalPages; page += 1) {
    if (page > 0) pdf.addPage();
    const isDense = denseFirst ? page < densePages : page >= totalPages - densePages;
    if (isDense) {
      pdf.setFontSize(11);
      pdf.text(dense, 40, 60, { maxWidth: 500 });
    }
  }
  return new Uint8Array(pdf.output("arraybuffer"));
}

test("R02: a dense page does not mask an image-only page (either order)", async () => {
  const forward = await extractPdfTextLayer(mixedPdf({ denseFirst: true }));
  assert.equal(forward.totalPages, 2);
  assert.equal(forward.usable, false, "page 2 has no text layer: must not look complete");
  assert.deepEqual(
    forward.pageDispositions.map((d) => d.disposition),
    ["text", "empty"],
  );

  const reversed = await extractPdfTextLayer(mixedPdf({ denseFirst: false }));
  assert.equal(reversed.totalPages, 2);
  assert.equal(reversed.usable, false);
  assert.deepEqual(
    reversed.pageDispositions.map((d) => d.disposition),
    ["empty", "text"],
  );
});

test("R02: an all-text document stays usable with every page dispositioned", async () => {
  const result = await extractPdfTextLayer(mixedPdf({ densePages: 2 }));
  assert.equal(result.totalPages, 2);
  assert.equal(result.usable, true);
  assert.deepEqual(
    result.pageDispositions.map((d) => d.disposition),
    ["text", "text"],
  );
});

test("R02: pages past the processing cap are counted, never silently dropped", async () => {
  const result = await extractPdfTextLayer(mixedPdf({ densePages: 51, totalPages: 51 }));
  assert.equal(result.totalPages, 51);
  assert.equal(result.usable, false, "51 pages with a 50-page cap cannot look complete");
});
