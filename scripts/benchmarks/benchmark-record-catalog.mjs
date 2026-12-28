// Report catalog benchmark: upload-date ordering vs true report-date ordering.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-record-catalog.mjs
//
// A report is often uploaded after the visit it describes, so createdAt can
// invert the true order. The metric is how often each ordering names the wrong
// report as MOST RECENT (ground truth: reportDate, falling back to createdAt).

import fc from "fast-check";
import { buildReportCatalog } from "../../src/lib/record-retrieval.ts";

const day = (min, max) => fc.date({ noInvalidDate: true, min: new Date(min), max: new Date(max) });
const report = fc.record({
  id: fc.uuid(),
  reportDate: day("2023-01-01", "2026-12-31"),
  createdAt: day("2023-01-01", "2026-12-31"),
});

const corpora = fc.sample(fc.array(report, { minLength: 3, maxLength: 12 }), 300);

function newestBy(reports, key) {
  return [...reports]
    .sort((a, b) => {
      const da = key(a).toISOString().slice(0, 10);
      const db = key(b).toISOString().slice(0, 10);
      return da.localeCompare(db) || a.id.localeCompare(b.id);
    })
    .at(-1).id;
}

let uploadWrong = 0;
let trueWrong = 0;
for (const reports of corpora) {
  const truth = newestBy(reports, (item) => item.reportDate ?? item.createdAt);
  if (newestBy(reports, (item) => item.createdAt) !== truth) uploadWrong += 1;
  const catalog = buildReportCatalog(reports);
  if (catalog.at(-1).id !== truth) trueWrong += 1;
}

console.table([
  {
    ordering: "upload date only (previous)",
    "newest misidentified": `${uploadWrong}/${corpora.length}`,
    decision: "DISCARD",
  },
  {
    ordering: "report date, fallback upload (in-house)",
    "newest misidentified": `${trueWrong}/${corpora.length}`,
    decision: "KEEP",
  },
]);
