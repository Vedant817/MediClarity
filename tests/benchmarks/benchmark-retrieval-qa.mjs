// Suite 3 retrieval benchmark (Goal 4/7): record-QA evaluation over the
// SHIPPED retrieval composition - parseRecordQuestion + selectReports
// (scope selection) with analyte lab-history appended newest-first -
// vs a recency-only baseline. Metrics: recall@1/@3/@5 and nDCG@5 with
// graded relevance (2 = exact intended report(s), 1 = same analyte,
// wrong instance). Deterministic seeded corpus; no model calls.
//
//   node --experimental-strip-types tests/benchmarks/benchmark-retrieval-qa.mjs [--ratchet] [--out results.json]

import { writeFileSync } from "node:fs";
import {
  buildReportCatalog,
  parseRecordQuestion,
  selectReports,
} from "../../src/lib/record-retrieval.ts";

const args = process.argv.slice(2);
const RATCHET = args.includes("--ratchet");
const outIdx = args.indexOf("--out");
const OUT = outIdx !== -1 ? args[outIdx + 1] : "";

function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261213);

const ANALYTES = [
  "HbA1c",
  "Hemoglobin",
  "Creatinine",
  "TSH",
  "Glucose",
  "LDL Cholesterol",
  "Platelets",
  "Vitamin D",
  "Sodium",
  "ALT",
];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// Corpus: 60 reports over 2024-01..2026-12, each carrying 3-7 analytes.
const REPORT_COUNT = 60;
const reports = [];
for (let i = 0; i < REPORT_COUNT; i += 1) {
  const monthOffset = Math.floor(rng() * 36);
  const year = 2024 + Math.floor(monthOffset / 12);
  const month = (monthOffset % 12) + 1;
  const day = 1 + Math.floor(rng() * 28);
  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const shuffled = [...ANALYTES].sort(() => rng() - 0.5);
  const labs = shuffled.slice(0, 3 + Math.floor(rng() * 5));
  // ReportIndexEntry sorts by reportDate (not a `date` field) - using
  // reportDate here is load-bearing (a `date` field silently breaks
  // catalog ordering and date-scope filtering).
  reports.push({ id: `r${i}`, reportDate: date, date, labs });
}
const catalog = buildReportCatalog(reports);
const byId = new Map(reports.map((r) => [r.id, r]));
const newestFirst = [...catalog].sort((a, b) => a.indexFromNewest - b.indexFromNewest);

function containing(analyte) {
  return newestFirst.filter((r) => byId.get(r.id).labs.includes(analyte));
}

// Queries constructed from ground truth so the intended answer is known.
const queries = [];
function addQuery(type, analyte, text, intendedIds) {
  queries.push({ type, analyte, text, intended: new Set(intendedIds) });
}
for (const analyte of ANALYTES) {
  const hits = containing(analyte);
  if (!hits.length) continue;
  addQuery("latest", analyte, `what is my latest ${analyte.toLowerCase()}?`, [hits[0].id]);
  addQuery("unspecified", analyte, `what was my ${analyte.toLowerCase()}?`, [hits[0].id]);
  addQuery("oldest", analyte, `what was my ${analyte.toLowerCase()} in my first-ever report?`, [
    hits[hits.length - 1].id,
  ]);
  if (hits.length >= 2) {
    addQuery("last_two", analyte, `compare my last two ${analyte.toLowerCase()} reports`, [
      hits[0].id,
      hits[1].id,
    ]);
  }
  const mid = hits[Math.floor(hits.length / 2)];
  const [y, m] = mid.date.split("-").map(Number);
  addQuery("month", analyte, `${analyte.toLowerCase()} in ${MONTHS[m - 1]} ${y}`, [mid.id]);
}
addQuery(
  "ends",
  "Glucose",
  "compare glucose in my first and most recent reports",
  [newestFirst[newestFirst.length - 1].id, newestFirst[0].id].filter(
    (id, i, arr) => arr.indexOf(id) === i && byId.get(id).labs.includes("Glucose"),
  ),
);

function gradeOf(reportId, query) {
  if (query.intended.has(reportId)) return 2;
  if (byId.get(reportId).labs.includes(query.analyte)) return 1;
  return 0;
}

function shippedRanking(query) {
  const intent = parseRecordQuestion(query.text);
  const scoped = selectReports(catalog, intent).map((r) => r.id);
  const seen = new Set(scoped);
  const history = containing(query.analyte)
    .map((r) => r.id)
    .filter((id) => !seen.has(id));
  return [...scoped, ...history];
}

function recencyRanking() {
  return newestFirst.map((r) => r.id);
}

function metricsFor(rankings) {
  let hits1 = 0;
  let hits3 = 0;
  let hits5 = 0;
  let ndcgSum = 0;
  for (const { query, ranking } of rankings) {
    const top = ranking.slice(0, 5);
    if (top[0] && gradeOf(top[0], query) === 2) hits1 += 1;
    if (top.slice(0, 3).some((id) => gradeOf(id, query) === 2)) hits3 += 1;
    if (top.some((id) => gradeOf(id, query) === 2)) hits5 += 1;
    let dcg = 0;
    top.forEach((id, i) => {
      dcg += gradeOf(id, query) / Math.log2(i + 2);
    });
    const ideal = [...query.intended]
      .map((id) => gradeOf(id, query))
      .concat(
        containing(query.analyte)
          .filter((r) => !query.intended.has(r.id))
          .map(() => 1),
      )
      .sort((a, b) => b - a)
      .slice(0, 5);
    const idcg = ideal.reduce((sum, g, i) => sum + g / Math.log2(i + 2), 0);
    ndcgSum += idcg > 0 ? dcg / idcg : 0;
  }
  const n = rankings.length;
  return {
    queries: n,
    recallAt1: Number((hits1 / n).toFixed(4)),
    recallAt3: Number((hits3 / n).toFixed(4)),
    recallAt5: Number((hits5 / n).toFixed(4)),
    ndcgAt5: Number((ndcgSum / n).toFixed(4)),
  };
}

const shipped = metricsFor(queries.map((q) => ({ query: q, ranking: shippedRanking(q) })));
const baseline = metricsFor(queries.map((q) => ({ query: q, ranking: recencyRanking() })));

const byType = {};
for (const type of [...new Set(queries.map((q) => q.type))]) {
  const subset = queries.filter((q) => q.type === type);
  byType[type] = metricsFor(subset.map((q) => ({ query: q, ranking: shippedRanking(q) })));
}

const results = {
  ranAt: new Date().toISOString(),
  corpusReports: REPORT_COUNT,
  shipped,
  baseline,
  byType,
};
console.log(`queries: ${queries.length}`);
console.log("shipped composition:", JSON.stringify(shipped));
console.log("recency baseline:  ", JSON.stringify(baseline));
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));

if (RATCHET) {
  // Floors from the creation run (2026-12-13, corrected corpus sorting
  // by reportDate): shipped recall@5 0.8627, nDCG 0.7409 vs recency
  // 0.5882/0.4958. Known composition weakness: oldest-scope queries bury
  // the oldest analyte-bearing report at the tail of newest-first lab
  // history (recall@5 0.5 for that type) - floors ratchet the measured
  // composition, per-type breakdown is in the artifact.
  const failures = [];
  if (shipped.recallAt5 < 0.8) failures.push(`recall@5 ${shipped.recallAt5} < 0.8`);
  if (shipped.ndcgAt5 < 0.7) failures.push(`nDCG ${shipped.ndcgAt5} < 0.7`);
  if (shipped.ndcgAt5 <= baseline.ndcgAt5)
    failures.push(`nDCG ${shipped.ndcgAt5} does not beat recency ${baseline.ndcgAt5}`);
  if (failures.length) {
    console.error("RETRIEVAL RATCHET FAIL:\n" + failures.join("\n"));
    process.exit(1);
  }
  console.log("RETRIEVAL RATCHET PASS");
}
