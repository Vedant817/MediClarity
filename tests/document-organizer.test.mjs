// F08 classifier (Stage 5): weak filename signals only, explicit
// unknown otherwise — suggestions never confirm a type.
import test from "node:test";
import assert from "node:assert/strict";
import { classifyDocumentHeuristic } from "../src/lib/document-organizer.ts";

test("filename signals suggest but never confirm", () => {
  assert.deepEqual(classifyDocumentHeuristic({ filename: "prescription-dr.pdf" }), {
    suggestedType: "prescription",
    signals: ["filename"],
  });
  assert.equal(
    classifyDocumentHeuristic({ filename: "Rx_copy.jpg" }).suggestedType,
    "prescription",
  );
  assert.equal(
    classifyDocumentHeuristic({ filename: "discharge-summary.pdf" }).suggestedType,
    "discharge_summary",
  );
  assert.equal(
    classifyDocumentHeuristic({ filename: "xray-report.pdf" }).suggestedType,
    "radiology_text",
  );
  assert.equal(
    classifyDocumentHeuristic({ filename: "vaccine-card.png" }).suggestedType,
    "vaccination_certificate",
  );
});

test("unknown is the explicit fallback, never a guess", () => {
  assert.deepEqual(
    classifyDocumentHeuristic({ filename: "scan001.pdf", mimeType: "application/pdf" }),
    {
      suggestedType: null,
      signals: [],
    },
  );
  assert.deepEqual(classifyDocumentHeuristic({}), { suggestedType: null, signals: [] });
  assert.deepEqual(classifyDocumentHeuristic({ filename: null, mimeType: null }), {
    suggestedType: null,
    signals: [],
  });
});
