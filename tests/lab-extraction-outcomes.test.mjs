// U06 (reliability plan §4.2): extraction outcomes are typed —
// ok / partial / no-results / malformed / unparseable — instead of one
// catch-all empty array. The model invoker is injected; grounding and
// schema validation run for real.
import test from "node:test";
import assert from "node:assert/strict";
import { extractStructuredLabsTyped } from "../src/lib/lab-extraction.ts";

const TEXT = "Hemoglobin 13.2 g/dL 12.0-15.5\nPlatelets 245 x10^3/uL";
const GOOD = { test: "Hemoglobin", value: 13.2, unit: "g/dL", refMin: 12.0, refMax: 15.5 };
const invokeReturning = (raw) => async () => raw;

test("ok: a fully valid array extracts with outcome ok", async () => {
  const result = await extractStructuredLabsTyped(
    TEXT,
    {},
    {
      invoke: invokeReturning(JSON.stringify([GOOD])),
    },
  );
  assert.equal(result.outcome, "ok");
  assert.equal(result.labs.length, 1);
  assert.equal(result.rejectedCount, 0);
});

test("partial: valid rows survive a rejected sibling, with the count kept", async () => {
  const result = await extractStructuredLabsTyped(
    TEXT,
    {},
    {
      invoke: invokeReturning(JSON.stringify([GOOD, { value: "not-a-row" }])),
    },
  );
  assert.equal(result.outcome, "partial");
  assert.equal(result.labs.length, 1);
  assert.equal(result.rejectedCount, 1);
});

test("no-results: an explicit empty array is a legitimate answer", async () => {
  const result = await extractStructuredLabsTyped(
    TEXT,
    {},
    {
      invoke: invokeReturning("[]"),
    },
  );
  assert.equal(result.outcome, "no-results");
  assert.deepEqual(result.labs, []);
});

test("malformed: a non-empty array with zero valid rows after retry", async () => {
  const result = await extractStructuredLabsTyped(
    TEXT,
    {},
    {
      invoke: invokeReturning(JSON.stringify([{ nope: true }])),
    },
  );
  assert.equal(result.outcome, "malformed");
  assert.deepEqual(result.labs, []);
});

test("unparseable: non-JSON model output after retry", async () => {
  const result = await extractStructuredLabsTyped(
    TEXT,
    {},
    {
      invoke: invokeReturning("the results are as follows: hemoglobin is fine"),
    },
  );
  assert.equal(result.outcome, "unparseable");
  assert.deepEqual(result.labs, []);
});
