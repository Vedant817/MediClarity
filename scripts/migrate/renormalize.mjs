// P4 T4.2 — re-normalization migration core (no database imports).
//
// T4.2 changed how a printed test name becomes a canonical name, a LOINC code,
// or an MC-UNMAPPED local code. Stored labs written by the old lexicon carry
// derived fields (canonicalName, loinc, localCode, normalization) that the
// current engine computes differently, so the migration policy is to REPLAY
// each row from its stored `original` block — the row as printed — and never to
// edit derived fields by hand: the `original` block is the source of truth for
// what the document said, and everything else is derived again from it.
//
// This module is deliberately pure and synchronous so the replay logic can be
// unit tested without a database; run-renormalize.mjs owns the connection, the
// dry-run report, and the writes.
import { normalizeLab } from "../../src/lib/labs.ts";

/** The `normalization.version` a row must carry to be considered current. */
export const CURRENT_NORMALIZATION_VERSION = "2026-10-15";

/** Derived fields the replay owns. Everything else on a lab row is left alone. */
export const RENORMALIZED_FIELDS = [
  "canonicalName",
  "value",
  "unit",
  "refMin",
  "refMax",
  "flag",
  "loinc",
  "loincReview",
  "localCode",
  "codingProvenance",
  "normalization",
];

export function needsRenormalization(doc) {
  return doc?.normalization?.version !== CURRENT_NORMALIZATION_VERSION;
}

function replayReportDate(doc) {
  if (doc?.date instanceof Date && !Number.isNaN(doc.date.valueOf())) {
    return doc.date.toISOString();
  }
  if (typeof doc?.date === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(doc.date)) {
    return doc.date;
  }
  return undefined;
}

/**
 * Recompute one stored lab's derived fields from its `original` row.
 * Returns `{ set, unset }` for a Mongo update, or null when the row cannot be
 * replayed (no usable `original`) — such rows are reported, never guessed at.
 */
export function buildRenormalizationUpdate(doc, fallbackDate) {
  const original = doc?.original;
  if (!original || typeof original.test !== "string" || original.test.trim() === "") return null;
  if (typeof original.value !== "number" || !Number.isFinite(original.value)) return null;

  const lab = normalizeLab(
    {
      test: original.test,
      value: original.value,
      unit: original.unit ?? undefined,
      refMin: original.refMin ?? undefined,
      refMax: original.refMax ?? undefined,
      reportDate: replayReportDate(doc),
      source: typeof doc.source === "string" ? doc.source : undefined,
      sourceLab: typeof doc.sourceLab === "string" ? doc.sourceLab : undefined,
      sourceCountry: typeof doc.sourceCountry === "string" ? doc.sourceCountry : undefined,
    },
    fallbackDate,
  );

  const derived = {
    canonicalName: lab.canonicalName,
    value: lab.value,
    unit: lab.unit,
    refMin: lab.refMin,
    refMax: lab.refMax,
    flag: lab.flag,
    loinc: lab.loinc,
    loincReview: lab.loincReview,
    localCode: lab.localCode,
    codingProvenance: lab.codingProvenance,
    normalization: lab.normalization,
  };

  const set = {};
  const unset = {};
  for (const field of RENORMALIZED_FIELDS) {
    if (derived[field] === undefined) unset[field] = "";
    else set[field] = derived[field];
  }
  return { set, unset };
}
