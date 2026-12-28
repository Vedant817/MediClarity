// Retrieval benchmark: local BM25 vs the recency baseline.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-retrieval.mjs
//
// Each generated report has unique topic terms and a random date. A query is
// built from one report's own terms, so the relevant document is known. The
// recency baseline (newest three) is what a chat does without retrieval.
// Metric: recall@3 and MRR over every query.

import fc from "fast-check";
import { rankDocuments } from "../../src/lib/local-retrieval.ts";

const COMMON = [
  "report",
  "value",
  "range",
  "result",
  "lab",
  "test",
  "blood",
  "serum",
  "panel",
  "high",
  "low",
  "printed",
  "doctor",
  "visit",
  "sample",
  "date",
  "summary",
  "note",
];
const DOCUMENT_COUNT = 60;

const documents = Array.from({ length: DOCUMENT_COUNT }, (_, index) => {
  const topics = [`topic${index}x`, `topic${index}y`, `topic${index}z`];
  const filler = fc.sample(fc.constantFrom(...COMMON), 25);
  return {
    id: `doc_${index}`,
    label: `Report ${index}`,
    date: new Date(Date.UTC(2024, 0, 1) + ((index * 37) % 700) * 86_400_000)
      .toISOString()
      .slice(0, 10),
    topics,
    text: [...filler, ...topics, ...fc.sample(fc.constantFrom(...COMMON), 10)].join(" "),
  };
});

const queries = documents.map((document) => ({
  query: `${document.topics[0]} ${document.topics[1]}`,
  relevant: document.id,
}));

const recency = [...documents]
  .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  .slice(0, 3)
  .map((document) => document.id);

const bm25Hits = queries.map(({ query }) =>
  rankDocuments(query, documents, { limit: 3 }).map((hit) => hit.id),
);
const bm25Recall = bm25Hits.filter((hits, index) => hits.includes(queries[index].relevant)).length;
const bm25Mrr =
  bm25Hits.reduce((sum, hits, index) => {
    const position = hits.indexOf(queries[index].relevant);
    return sum + (position >= 0 ? 1 / (position + 1) : 0);
  }, 0) / queries.length;
const recencyRecall = queries.filter(({ relevant }) => recency.includes(relevant)).length;

function time(fn, iterations = 200) {
  for (let index = 0; index < 20; index += 1) fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn();
  return Number(((performance.now() - start) / iterations).toFixed(3));
}

const bm25Ms = time(() =>
  queries.forEach(({ query }) => rankDocuments(query, documents, { limit: 3 })),
);
const recencyMs = time(() => {
  [...documents].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, 3);
});

console.table([
  {
    approach: "recency baseline (newest 3)",
    "recall@3": `${recencyRecall}/${queries.length}`,
    mrr: (recencyRecall / queries.length / 1).toFixed(3),
    "ms per query set": recencyMs,
    decision: "DISCARD",
  },
  {
    approach: "local BM25 (in-house)",
    "recall@3": `${bm25Recall}/${queries.length}`,
    mrr: bm25Mrr.toFixed(3),
    "ms per query set": bm25Ms,
    decision: "KEEP",
  },
]);
console.log(`corpus: ${documents.length} documents, ${queries.length} queries`);
