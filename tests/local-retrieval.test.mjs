// Property tests for local lexical retrieval: deterministic, bounded,
// grounded, and rank-ordered by relevance.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { rankDocuments, tokenize } from "../src/lib/local-retrieval.ts";

const document = fc.record({
  id: fc.uuid(),
  text: fc.string({ maxLength: 120 }),
  label: fc.option(fc.string({ maxLength: 30 }), { nil: null }),
  date: fc.option(fc.constant("2026-01-05"), { nil: null }),
});
const query = fc.string({ maxLength: 60 });

test("ranking is deterministic and bounded", () => {
  fc.assert(
    fc.property(fc.array(document, { maxLength: 12 }), query, (documents, question) => {
      const first = rankDocuments(question, documents);
      const second = rankDocuments(question, documents);
      assert.deepEqual(first, second);
      assert.ok(first.length <= 3);
      for (const hit of first) {
        assert.ok(
          documents.some((item) => item.id === hit.id),
          "no invented document",
        );
        assert.ok(Number.isFinite(hit.score) && hit.score > 0);
      }
    }),
    { numRuns: 200 },
  );
});

test("a document with a distinctive term outranks one without it", () => {
  const documents = [
    { id: "a", text: "vitamin d deficiency noted" },
    { id: "b", text: "thyroid panel reviewed" },
    { id: "c", text: "general checkup" },
  ];
  const hits = rankDocuments("vitamin d", documents);
  assert.equal(hits[0].id, "a");
  assert.ok(!hits.some((hit) => hit.id === "b"), "unrelated documents never appear");
});

test("more occurrences of the query term score higher", () => {
  const documents = [
    { id: "once", text: "creatinine elevated" },
    { id: "twice", text: "creatinine again, creatinine trend" },
    { id: "none", text: "hemoglobin stable" },
  ];
  const hits = rankDocuments("creatinine", documents);
  assert.deepEqual(
    hits.map((hit) => hit.id),
    ["twice", "once"],
  );
});

test("equal documents tie-break by id, stably", () => {
  const documents = [
    { id: "z", text: "glucose high" },
    { id: "a", text: "glucose high" },
  ];
  assert.deepEqual(
    rankDocuments("glucose", documents).map((hit) => hit.id),
    ["a", "z"],
  );
});

test("empty and stopword-only queries return nothing", () => {
  const documents = [{ id: "a", text: "the report of my lab" }];
  assert.deepEqual(rankDocuments("", documents), []);
  assert.deepEqual(rankDocuments("the of my report", documents), []);
  assert.deepEqual(rankDocuments("glucose", []), []);
  assert.deepEqual(tokenize("  HbA1c 7.1 the value "), ["hba1c", "value"]);
});

test("the limit is clamped", () => {
  const documents = Array.from({ length: 20 }, (_, index) => ({
    id: `doc_${index}`,
    text: "glucose value",
  }));
  assert.equal(rankDocuments("glucose", documents, { limit: 100 }).length, 10);
  assert.equal(rankDocuments("glucose", documents, { limit: 0 }).length, 1);
});
