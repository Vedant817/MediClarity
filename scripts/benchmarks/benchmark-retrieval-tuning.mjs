// BM25 parameter tuning: does the literature's default (k1=1.2, b=0.75) hold
// on our corpus, or does a grid-searched setting win?
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-retrieval-tuning.mjs
//
// Research basis: Robertson & Zaragoza, "The Probabilistic Relevance
// Framework: BM25 and Beyond" (2009) - k1 controls term-frequency saturation
// and b controls length normalization; both are conventionally chosen by grid
// search on the target collection rather than assumed.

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
const DOCUMENT_COUNT = 120;

const documents = Array.from({ length: DOCUMENT_COUNT }, (_, index) => {
  const topics = [`topic${index}x`, `topic${index}y`];
  return {
    id: `doc_${index}`,
    date: new Date(Date.UTC(2024, 0, 1) + ((index * 37) % 700) * 86_400_000)
      .toISOString()
      .slice(0, 10),
    text: [
      ...fc.sample(fc.constantFrom(...COMMON), 40),
      ...topics,
      ...fc.sample(fc.constantFrom(...COMMON), 10),
    ].join(" "),
    topics,
  };
});

const queries = documents.map((document) => ({
  query: document.topics.join(" "),
  relevant: document.id,
}));

function evaluate(k1, b) {
  let recall = 0;
  let reciprocalRank = 0;
  for (const { query, relevant } of queries) {
    const hits = rankDocuments(query, documents, { limit: 3, k1, b }).map((hit) => hit.id);
    const position = hits.indexOf(relevant);
    if (position >= 0) {
      recall += 1;
      reciprocalRank += 1 / (position + 1);
    }
  }
  return {
    recall: recall / queries.length,
    mrr: reciprocalRank / queries.length,
  };
}

const K1_VALUES = [0.6, 0.9, 1.2, 1.5, 2.0];
const B_VALUES = [0, 0.3, 0.5, 0.75, 1];

const grid = [];
for (const k1 of K1_VALUES) {
  for (const b of B_VALUES) {
    const result = evaluate(k1, b);
    grid.push({ k1, b, "recall@3": result.recall.toFixed(3), mrr: result.mrr.toFixed(3) });
  }
}
const best = [...grid].sort(
  (a, b) => Number(b["recall@3"]) - Number(a["recall@3"]) || Number(b.mrr) - Number(a.mrr),
)[0];
const shipped = grid.find((entry) => entry.k1 === 1.2 && entry.b === 0.75);

console.log(
  `corpus: ${documents.length} documents, ${queries.length} queries, grid ${K1_VALUES.length}x${B_VALUES.length}`,
);
console.log("shipped default (k1=1.2, b=0.75):", JSON.stringify(shipped));
console.log("best on this corpus:          ", JSON.stringify(best));
if (
  Number(best["recall@3"]) <= Number(shipped["recall@3"]) &&
  Number(best.mrr) <= Number(shipped.mrr)
) {
  console.log("DECISION: keep the shipped defaults - no setting beats them here.");
} else {
  console.log("DECISION: a tuned setting wins on this corpus; review before changing the default.");
}
