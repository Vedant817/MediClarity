// Property test for packet pagination (fix(packet) b3242e1): whatever the row
// count or summary length, every page carries the information-only line and no
// lab row is lost on the way through the pages.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { jsPDF } from "jspdf";

import { buildDoctorPacket } from "../src/lib/doctor-packet.ts";
import { pdfPages } from "../scripts/dev/pdf-text.mjs";

test("every page keeps the disclaimer and every row survives pagination", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 25 }),
      fc.integer({ min: 1, max: 5 }),
      async (rowCount, summarySections) => {
        const labs = Array.from({ length: rowCount }, (_, index) => ({
          canonicalName: `Analyte ${index}`,
          test: `Analyte ${index}`,
          value: index + 0.5,
          unit: "mg/dL",
          refMin: 1,
          refMax: 20,
          flag: index % 2 ? "high" : "normal",
        }));
        const summary = Array.from(
          { length: summarySections },
          (_, index) =>
            `## Section ${index}\n\nParagraph ${index}. This is a long explanatory line that wraps across several lines of the page and flows onto the next page when needed.`,
        ).join("\n\n");

        const pdf = new jsPDF({ unit: "pt", format: "a4" });
        buildDoctorPacket(pdf, { createdAt: new Date("2026-09-16"), summary, labs });
        const pages = await pdfPages(pdf.output("arraybuffer"));

        for (const [index, text] of pages.entries()) {
          assert.match(
            text,
            /information only, not medical advice/i,
            `disclaimer missing on page ${index + 1}`,
          );
          assert.match(text, new RegExp(`Page ${index + 1} of ${pages.length}`));
        }
        const full = pages.join("\n");
        for (const lab of labs) {
          assert.ok(full.includes(lab.canonicalName), `row lost: ${lab.canonicalName}`);
        }
      },
    ),
    { numRuns: 8 },
  );
});
