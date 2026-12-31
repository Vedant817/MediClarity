// A01 (Stage 5): evidence selection resolution — negation, past,
// family history, side conflicts, and manual exploration degrade
// conservatively; only affirmed current single-subject evidence
// may select a sub-region.
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyEvidenceSentence,
  extractEvidenceItems,
  resolveEvidenceSelection,
} from "../src/lib/anatomy/evidence-selection.ts";

test("affirmed current right-kidney cortex sentence selects the sub-region with side", () => {
  const items = extractEvidenceItems(
    "The right kidney cortex shows reduced perfusion on the current study. Other organs unremarkable.",
  );
  const selection = resolveEvidenceSelection("right-kidney", items);
  assert.equal(selection.mode, "subregion");
  assert.equal(selection.subRegion, "right-kidney-cortex");
  assert.equal(selection.side, "right");
});

test("negated-only evidence degrades to text, never a sub-region", () => {
  const items = extractEvidenceItems("No definite abnormality is seen in the right kidney cortex.");
  const selection = resolveEvidenceSelection("right-kidney", items);
  assert.equal(selection.mode, "text");
  assert.equal(selection.subRegion, null);
  assert.deepEqual(selection.reasons, ["negated-or-unsupported"]);
});

test("past-only evidence selects at most the organ", () => {
  const items = extractEvidenceItems(
    "Previously, the right kidney cortex showed reduced perfusion. This has since resolved.",
  );
  const selection = resolveEvidenceSelection("right-kidney", items);
  assert.equal(selection.mode, "organ");
  assert.equal(selection.subRegion, null);
  assert.deepEqual(selection.reasons, ["past-evidence-only"]);
});

test("family-history evidence is text-only", () => {
  const familyOnly = resolveEvidenceSelection(
    "right-kidney",
    extractEvidenceItems("Family history of kidney disease in the father."),
  );
  assert.equal(familyOnly.mode, "text");
  assert.deepEqual(familyOnly.reasons, ["family-history-only"]);

  // A patient's own affirmed sentence still resolves normally; the
  // family-history sentence contributes nothing.
  const mixed = resolveEvidenceSelection(
    "right-kidney",
    extractEvidenceItems(
      "Family history of kidney disease in the mother. The right kidney cortex shows reduced perfusion.",
    ),
  );
  assert.equal(mixed.mode, "subregion");
});

test("conflicting sides degrade to organ overview with unknown side", () => {
  const items = extractEvidenceItems(
    "The left kidney cortex is enlarged. The right kidney cortex is shrunken.",
  );
  const left = resolveEvidenceSelection("kidney", items);
  assert.equal(left.mode, "organ");
  assert.equal(left.side, "unknown");
});

test("manual exploration is never a finding; empty evidence restores overview", () => {
  const manual = classifyEvidenceSentence("Right kidney cortex enlarged.", { source: "manual" });
  assert.equal(resolveEvidenceSelection("right-kidney", [manual]).mode, "overview");
  assert.equal(resolveEvidenceSelection("kidney", []).mode, "overview");
  assert.deepEqual(resolveEvidenceSelection("kidney", []).reasons, ["no-evidence"]);
});

test("classifier marks polarity/time/side deterministically", () => {
  const negated = classifyEvidenceSentence("No nodule in the left lung.");
  assert.equal(negated.polarity, "negated");
  assert.equal(negated.side, "left");
  assert.equal(negated.organId, "lung");

  const past = classifyEvidenceSentence("Prior imaging showed a thyroid enlargement.");
  assert.equal(past.timeContext, "past");
  assert.equal(past.organId, "thyroid");
});
