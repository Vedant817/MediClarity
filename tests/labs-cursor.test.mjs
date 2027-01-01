// T01 cursor codec: round-trip fidelity and tamper rejection.
import test from "node:test";
import assert from "node:assert/strict";
import { decodeLabsCursor, encodeLabsCursor } from "../src/lib/labs-cursor.ts";

test("encode/decode round-trips date and id", () => {
  const date = new Date("2026-12-01T05:30:00.000Z");
  const id = "507f1f77bcf86cd799439011";
  const decoded = decodeLabsCursor(encodeLabsCursor(date, id));
  assert.deepEqual(decoded, { dateMs: date.getTime(), id });
});

test("tampered or malformed cursors decode to null", () => {
  assert.equal(decodeLabsCursor(""), null);
  assert.equal(decodeLabsCursor("not-base64-json!!!"), null);
  assert.equal(decodeLabsCursor(Buffer.from("{}").toString("base64url")), null);
  assert.equal(
    decodeLabsCursor(
      Buffer.from(JSON.stringify({ d: "soon", i: "507f1f77bcf86cd799439011" })).toString(
        "base64url",
      ),
    ),
    null,
  );
  assert.equal(
    decodeLabsCursor(
      Buffer.from(JSON.stringify({ d: 123, i: "not-an-object-id" })).toString("base64url"),
    ),
    null,
  );
});
