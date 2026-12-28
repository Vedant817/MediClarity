// P4 T4.2 — the re-normalization replay core.
//
// The migration must be able to prove, without a database, that an old row
// replays to the fields today's engine would write: the canonical name follows
// the table, glucose rows get their specific codes, and MC-LOCAL local codes
// are replaced (or removed) by the MC-UNMAPPED scheme.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildRenormalizationUpdate,
  CURRENT_NORMALIZATION_VERSION,
  needsRenormalization,
} from "../scripts/migrations/renormalize.mjs";

const fallback = new Date("2026-10-15T00:00:00.000Z");

test("a legacy Urea row replays into a coded row", () => {
  const doc = {
    original: { test: "Urea", value: 42, unit: "mg/dL", refMin: 15, refMax: 40 },
    canonicalName: "Urea",
    value: 42,
    unit: "mg/dL",
    refMin: 15,
    refMax: 40,
    flag: "high",
    localCode: "MC-LOCAL:urea-1a2b3c4d",
    codingProvenance: "not in the curated vocabulary",
    date: new Date("2026-09-01T00:00:00.000Z"),
    normalization: {
      version: "2026-08-31",
      aliasMatched: false,
      unitConverted: false,
      loincMapping: "none",
    },
  };

  assert.equal(needsRenormalization(doc), true);
  const update = buildRenormalizationUpdate(doc, fallback);
  assert.ok(update, "an old row with an original must replay");
  assert.equal(update.set.loinc, "3091-6");
  assert.equal(update.set.canonicalName, "Urea");
  assert.equal(update.set.flag, "high");
  assert.equal(update.set.value, 42);
  assert.equal("localCode" in update.set, false, "the legacy local code must not be carried over");
  assert.equal("localCode" in update.unset, true, "the legacy local code must be removed");
  assert.equal(update.set.normalization.version, CURRENT_NORMALIZATION_VERSION);
  assert.equal(update.set.normalization.aliasMatched, true);
  assert.equal(update.set.normalization.loincMapping, "curated_v1");
});

test("an old fasting-glucose row replays with the fasting code and the conversion", () => {
  const doc = {
    original: { test: "Fasting Glucose", value: 101, unit: "mg/dL", refMin: 70, refMax: 110 },
    canonicalName: "Glucose",
    value: 5.6054434,
    unit: "mmol/L",
    refMin: 3.8849608,
    refMax: 6.1049383,
    flag: "normal",
    loinc: "2345-7",
    loincReview: "provisional_unreviewed",
    date: new Date("2026-08-20T00:00:00.000Z"),
    normalization: {
      version: "2026-08-31",
      aliasMatched: true,
      unitConverted: true,
      conversion: "mg/dL to mmol/L (glucose)",
      loincMapping: "curated_table",
    },
  };

  const update = buildRenormalizationUpdate(doc, fallback);
  assert.equal(update.set.loinc, "1558-6", "the random-row code must not survive on a fasting row");
  assert.equal(update.set.value, 5.6054434);
  assert.equal(update.set.unit, "mmol/L");
  assert.equal(update.set.loincReview, "double_checked");
  assert.equal(update.set.normalization.loincMapping, "curated_v1");
});

test("an old ambiguous name replays into the MC-UNMAPPED scheme", () => {
  const doc = {
    original: { test: "Sugar", value: 104, unit: "mg/dL" },
    canonicalName: "Sugar",
    value: 104,
    unit: "mg/dL",
    flag: "unknown",
    localCode: "MC-LOCAL:sugar-deadbeef",
    normalization: {
      version: "2026-08-31",
      aliasMatched: false,
      unitConverted: false,
      loincMapping: "none",
    },
  };

  const update = buildRenormalizationUpdate(doc, fallback);
  assert.match(update.set.localCode, /^MC-UNMAPPED-[0-9a-f]{8}$/);
  assert.equal("loinc" in update.set, false);
  assert.equal("loinc" in update.unset, true);
  assert.equal(update.set.normalization.loincMapping, "none");
});

test("the replay is deterministic, and an already current row is left alone", () => {
  const doc = {
    original: { test: "Hb", value: 11, unit: "g/dL" },
    unrelatedStoredField: 42,
    normalization: { version: "2026-08-31" },
  };
  const first = buildRenormalizationUpdate(doc, fallback);
  const second = buildRenormalizationUpdate(doc, fallback);
  assert.deepEqual(first, second);

  const current = { ...doc, normalization: first.set.normalization };
  assert.equal(needsRenormalization(current), false);

  // The replay owns derived fields only; the date and unrelated fields are
  // never rewritten.
  assert.equal("date" in first.set, false);
  assert.equal("unrelatedStoredField" in first.set, false);
});

test("a row without a replayable original is reported, not guessed at", () => {
  assert.equal(buildRenormalizationUpdate({}, fallback), null);
  assert.equal(buildRenormalizationUpdate({ original: null }, fallback), null);
  assert.equal(buildRenormalizationUpdate({ original: { test: "  ", value: 1 } }, fallback), null);
  assert.equal(
    buildRenormalizationUpdate({ original: { test: "Hb", value: Number.NaN } }, fallback),
    null,
  );
  assert.equal(
    buildRenormalizationUpdate({ original: { test: "Hb", value: "12" } }, fallback),
    null,
  );
});
