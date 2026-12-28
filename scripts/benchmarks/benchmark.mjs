// P6/P7 performance harness: reproducible microbenchmarks of the hot pure
// paths. Run with:
//
//   node --experimental-strip-types scripts/benchmarks/benchmark.mjs [--out <file>]
//
// Every number is measured on this machine, warmup included, and printed with
// its iteration count. Compare runs by their "us/op" column.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { validateEvent } from "../../src/lib/analytics.ts";
import { findAnalyteByName } from "../../src/lib/analyte-table.ts";
import { auditEventHash, canonicalJson } from "../../src/lib/audit-chain.ts";
import { buildDoctorPacket } from "../../src/lib/doctor-packet.ts";
import { parsePrintedRange } from "../../src/lib/range-parse.ts";
import { redact } from "../../src/lib/redact.ts";
import { buildSeries, deltaFor } from "../../src/lib/trend-series.ts";

function bench(name, fn, { iterations = 2000, warmup = 200 } = {}) {
  for (let index = 0; index < warmup; index += 1) fn(index);
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn(index);
  const elapsed = performance.now() - start;
  return {
    name,
    iterations,
    elapsedMs: Number(elapsed.toFixed(1)),
    usPerOp: Number(((elapsed * 1000) / iterations).toFixed(2)),
    opsPerSec: Math.round(iterations / (elapsed / 1000)),
  };
}

// A telemetry-shaped payload with nested PHI and identifiers.
const logPayload = {
  route: "/api/reports/ingest",
  status: 200,
  durationMs: 1234,
  requestId: "req_abc",
  userId: "user_2abc",
  patientName: "Asha Example",
  summary: "HbA1c 7.1 % (4-5.6). Call 9876543210 or asha@example.com.",
  nested: {
    labs: Array.from({ length: 20 }, (_, i) => ({
      name: `analyte ${i}`,
      value: i,
      phone: "9876543210",
    })),
  },
  list: Array.from({ length: 50 }, (_, i) => `row ${i} 12/03/2026`),
};

const labs = Array.from({ length: 2000 }, (_, index) => ({
  id: `lab_${index}`,
  canonicalName: ["HbA1c", "Glucose", "TSH", "Creatinine", "Vitamin D"][index % 5],
  test: ["HbA1c", "Fasting Blood Sugar", "TSH", "Creatinine", "Vitamin D"][index % 5],
  value: 5 + (index % 120) / 10,
  unit: "%",
  ucumUnit: "%",
  refMin: 4,
  refMax: 5.6,
  flag: "normal",
  date: new Date(Date.UTC(2024, 0, 1 + (index % 700))).toISOString(),
  original: { value: 5 + (index % 120) / 10, unit: "%" },
}));

const packetLabs = Array.from({ length: 60 }, (_, index) => ({
  canonicalName: `Analyte ${index}`,
  test: `Analyte ${index}`,
  value: (index % 20) * 1.5,
  unit: "mg/dL",
  refMin: 1,
  refMax: 25,
  flag: index % 3 === 0 ? "high" : "normal",
}));
const packetSummary = Array.from(
  { length: 40 },
  (_, index) =>
    `## Section ${index}\n\nParagraph ${index} with **bold** and a value ${index}.0 mg/dL.\n\n- bullet one\n- bullet two`,
).join("\n\n");

function fakePdf() {
  let pages = 1;
  return {
    setFont() {},
    setFontSize() {},
    setTextColor() {},
    setDrawColor() {},
    setFillColor() {},
    setLineWidth() {},
    splitTextToSize(text, width) {
      const per = Math.max(1, Math.floor(width / 5));
      const chunks = [];
      for (let index = 0; index < text.length; index += per)
        chunks.push(text.slice(index, index + per));
      return chunks;
    },
    text() {},
    line() {},
    rect() {},
    addPage() {
      pages += 1;
    },
    setPage() {},
    getNumberOfPages() {
      return pages;
    },
  };
}

const results = [
  bench("redact: nested log payload", () => redact(logPayload)),
  bench("trends: buildSeries 2000 rows", () => buildSeries(labs), { iterations: 100 }),
  bench("trends: deltaFor", () => deltaFor(buildSeries(labs)[0]), { iterations: 100 }),
  bench("analyte: findAnalyteByName", (index) =>
    findAnalyteByName(index % 2 ? "HbA1c" : "Fasting Blood Sugar"),
  ),
  bench("range: parsePrintedRange", (index) =>
    parsePrintedRange(index % 2 ? "4.0 - 5.6" : "70-99 mg/dL"),
  ),
  bench("audit: canonicalJson + hash", (index) =>
    auditEventHash({
      scope: "user_1",
      seq: index,
      prevHash: "0".repeat(64),
      action: "view",
      resourceType: "report",
      resourceId: `report_${index}`,
      metadata: { index, nested: { a: 1, b: [2, 3] } },
      createdAt: new Date().toISOString(),
    }),
  ),
  bench("audit: canonicalJson nested", () => canonicalJson(logPayload)),
  bench("analytics: validateEvent", () =>
    validateEvent("report_processed", { pages: 3, durationBucket: "1-5s", success: true }),
  ),
  bench(
    "packet: buildDoctorPacket 60 labs",
    () =>
      buildDoctorPacket(fakePdf(), {
        createdAt: new Date(),
        summary: packetSummary,
        labs: packetLabs,
      }),
    { iterations: 50 },
  ),
];

console.table(results);
const outIndex = process.argv.indexOf("--out");
if (outIndex >= 0) {
  const out = process.argv[outIndex + 1];
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    `${JSON.stringify({ node: process.version, at: new Date().toISOString(), results }, null, 2)}\n`,
  );
  console.log(`wrote ${out}`);
}
