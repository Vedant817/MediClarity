// F07 registry mechanics: publish gate (source + reviewer + date),
// alias-collision rejection, level fallback, and candidate
// resolution that never guesses between meanings.
import test from "node:test";
import assert from "node:assert/strict";
import {
  explainAtLevel,
  findGlossaryCandidates,
  glossaryRegistry,
  listGlossaryEntries,
  parseGlossaryRegistry,
} from "../src/lib/glossary.ts";
import { getAnalytesByCanonicalName } from "../src/lib/analyte-table.ts";

function cloneRegistry() {
  return JSON.parse(JSON.stringify(glossaryRegistry));
}

test("seeded registry loads, is reviewed, and every canonical mapping resolves", () => {
  assert.equal(listGlossaryEntries().length, 7);
  for (const entry of glossaryRegistry.entries) {
    assert.equal(entry.review.status, "reviewed", entry.slug);
    assert.ok(entry.review.reviewer && entry.review.reviewedAt, entry.slug);
    assert.ok(entry.source.path || entry.source.url, entry.slug);
    for (const canonicalName of entry.canonicalNames) {
      assert.ok(
        getAnalytesByCanonicalName(canonicalName).length > 0,
        `${entry.slug} canonical "${canonicalName}" must exist in the curated table`,
      );
    }
  }
});

test("publish gate rejects entries without source, reviewer, or review date", () => {
  const noSource = cloneRegistry();
  noSource.entries[0].source = { label: "x", url: null, path: null };
  assert.throws(() => parseGlossaryRegistry(noSource), /source/);

  const noReviewer = cloneRegistry();
  noReviewer.entries[0].review.reviewer = null;
  assert.throws(() => parseGlossaryRegistry(noReviewer), /review/);

  const pending = cloneRegistry();
  pending.entries[0].review.status = "pending";
  assert.throws(() => parseGlossaryRegistry(pending), /review/);

  const badDate = cloneRegistry();
  badDate.entries[0].review.reviewedAt = "not-a-date";
  assert.throws(() => parseGlossaryRegistry(badDate), /review date/);
});

test("alias collisions across entries are rejected", () => {
  const collision = cloneRegistry();
  collision.entries[1].aliases.push(collision.entries[0].aliases[0]);
  assert.throws(() => parseGlossaryRegistry(collision), /claimed by both/);

  const dupSlug = cloneRegistry();
  dupSlug.entries[1].slug = dupSlug.entries[0].slug;
  assert.throws(() => parseGlossaryRegistry(dupSlug), /duplicate glossary slug/);
});

test("alias and full-name lookups resolve to the reviewed entry with merged analyte", () => {
  const tsh = findGlossaryCandidates("thyroid stimulating hormone");
  assert.equal(tsh.length, 1);
  assert.equal(tsh[0].kind, "term");
  assert.equal(tsh[0].entry.slug, "tsh");
  assert.equal(tsh[0].analyte?.canonicalName, "TSH");

  const vitD = findGlossaryCandidates("vitamin d");
  assert.equal(vitD.length, 1);
  assert.equal(vitD[0].entry.slug, "vitamin-d");
  assert.deepEqual(vitD[0].canonicalNames, ["Vitamin D"]);
});

test("unmapped terms return identity-only candidates; unknown terms return none", () => {
  const creatinine = findGlossaryCandidates("creatinine");
  assert.equal(creatinine.length, 1);
  assert.equal(creatinine[0].kind, "analyte");
  assert.equal(creatinine[0].entry, null);
  assert.equal(creatinine[0].analyte.canonicalName, "Creatinine");

  assert.deepEqual(findGlossaryCandidates("definitely-not-a-test"), []);
  assert.deepEqual(findGlossaryCandidates("   "), []);
});

test("a term matching both an entry and an unmapped analyte returns both, never a guess", () => {
  const synthetic = [
    {
      slug: "synthetic-panel",
      term: "Synthetic Panel",
      fullName: "Synthetic Panel",
      aliases: ["glucose"],
      canonicalNames: ["TSH"],
      levels: { simple: "Simple.", standard: "Standard." },
      commonlyPrintedUnits: [],
      relatedTerms: [],
      source: { label: "test", url: null, path: "/lab-tests/synthetic" },
      review: { status: "reviewed", reviewer: "test", reviewedAt: "2026-01-01" },
      languages: ["en"],
    },
  ];
  const candidates = findGlossaryCandidates("glucose", synthetic);
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates.map((c) => c.kind).sort(), ["analyte", "term"]);
});

test("detailed level falls back to standard with an honest note", () => {
  const entry = {
    levels: { simple: "Simple.", standard: "Standard." },
  };
  const fallback = explainAtLevel(entry, "detailed");
  assert.equal(fallback.levelUsed, "standard");
  assert.equal(fallback.text, "Standard.");
  assert.match(fallback.levelNote, /not published/);

  const simple = explainAtLevel(entry, "simple");
  assert.deepEqual(simple, { text: "Simple.", levelUsed: "simple", levelNote: null });
});

test("near-identical abbreviations do not collapse into each other", () => {
  // "tsh" is a reviewed term; a different thyroid abbreviation must
  // not silently return the TSH entry.
  const t3 = findGlossaryCandidates("free t3");
  assert.ok(t3.every((c) => c.entry?.slug !== "tsh"));
});
