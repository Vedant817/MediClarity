// F12 import dedupe: source identity + revision resolution inside
// one bundle. Distinct visits (different instants) never merge.
import test from "node:test";
import assert from "node:assert/strict";
import { importFhirBundle } from "../src/lib/interop/fhir-import.ts";

function obs({ id, versionId, value, date = "2026-03-01T09:00:00Z", fullUrl }) {
  return {
    fullUrl: fullUrl ?? (id ? `urn:uuid:${id}` : undefined),
    resource: {
      resourceType: "Observation",
      id,
      meta: versionId !== undefined ? { versionId } : undefined,
      status: "final",
      code: { text: "Glucose" },
      valueQuantity: { value, unit: "mg/dL", system: "http://unitsofmeasure.org", code: "mg/dL" },
      effectiveDateTime: date,
      referenceRange: [
        {
          low: { value: 70, unit: "mg/dL" },
          high: { value: 99, unit: "mg/dL" },
        },
      ],
    },
  };
}

function bundle(entries) {
  return { resourceType: "Bundle", type: "collection", entry: entries };
}

test("same identity + revision dedupes to one lab", () => {
  const result = importFhirBundle(
    bundle([
      obs({ id: "o1", versionId: "1", value: 100 }),
      obs({ id: "o1", versionId: "1", value: 100 }),
    ]),
  );
  assert.equal(result.labs.length, 1);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, "duplicate_source_identity");
  assert.equal(result.labs[0].sourceIdentity, "res:urn:uuid:o1");
});

test("higher revision wins; superseded revision is skipped with reason", () => {
  const result = importFhirBundle(
    bundle([
      obs({ id: "o1", versionId: "1", value: 100 }),
      obs({ id: "o1", versionId: "2", value: 120 }),
    ]),
  );
  assert.equal(result.labs.length, 1);
  assert.equal(result.labs[0].value, 120);
  assert.equal(result.labs[0].sourceRevision, "2");
  assert.equal(result.skipped[0].reason, "superseded_revision");
  assert.equal(result.skipped[0].index, 0);
});

test("distinct visits never merge (computed identity includes the instant)", () => {
  const result = importFhirBundle(
    bundle([
      obs({ value: 100, date: "2026-03-01T09:00:00Z" }),
      obs({ value: 100, date: "2026-04-01T09:00:00Z" }),
    ]),
  );
  assert.equal(result.labs.length, 2);
  assert.notEqual(result.labs[0].sourceIdentity, result.labs[1].sourceIdentity);
});

test("identical id-less observations dedupe by computed key", () => {
  const result = importFhirBundle(bundle([obs({ value: 100 }), obs({ value: 100 })]));
  assert.equal(result.labs.length, 1);
  assert.equal(result.skipped[0].reason, "duplicate_source_identity");
  assert.match(result.labs[0].sourceIdentity, /^key:/);
});
