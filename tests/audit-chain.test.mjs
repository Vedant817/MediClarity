// P6 T2.14 -- the audit hash chain: canonical hashing and tamper detection.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  auditEventHash,
  canonicalJson,
  GENESIS_HASH,
  verifyAuditChain,
  verifyAuditChainForScope,
} from "../src/lib/audit-chain.ts";

function chain(count, scope = "user_1") {
  const events = [];
  let prevHash = GENESIS_HASH;
  for (let seq = 1; seq <= count; seq += 1) {
    const event = {
      scope,
      seq,
      prevHash,
      action: "view",
      actorId: scope,
      resourceType: "report",
      resourceId: `report_${seq}`,
      metadata: { seq },
      createdAt: `2026-01-0${seq}T00:00:00.000Z`,
    };
    const hash = auditEventHash(event);
    events.push({ ...event, hash });
    prevHash = hash;
  }
  return events;
}

test("canonical JSON is key-order independent", () => {
  assert.equal(
    canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }),
    canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }),
  );
  assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: 2 }));
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
});

test("a valid chain verifies and reports its head", () => {
  const events = chain(3);
  const result = verifyAuditChain(events);
  assert.equal(result.ok, true);
  assert.equal(result.count, 3);
  assert.equal(result.head, events[2].hash);
});

test("modifying, deleting or reordering an event fails at the exact seq", () => {
  const tampered = chain(3);
  tampered[1] = { ...tampered[1], metadata: { seq: "changed" } };
  assert.deepEqual(verifyAuditChain(tampered), {
    ok: false,
    scope: "user_1",
    seq: 2,
    reason: "hash does not match the content",
  });

  const deleted = chain(3).filter((event) => event.seq !== 2);
  const deletedResult = verifyAuditChain(deleted);
  assert.equal(deletedResult.ok, false);
  assert.equal(deletedResult.seq, 2);
  assert.match(deletedResult.reason, /missing/);

  const reordered = chain(3);
  [reordered[1], reordered[2]] = [reordered[2], reordered[1]];
  const reorderedResult = verifyAuditChain(reordered);
  assert.equal(reorderedResult.ok, false);
  assert.equal(reorderedResult.seq, 2);

  // Rewriting a hash to match a modified event still breaks the next link.
  const rewritten = chain(3);
  rewritten[1] = { ...rewritten[1], metadata: { seq: "changed" } };
  rewritten[1].hash = auditEventHash(rewritten[1]);
  const nextResult = verifyAuditChain(rewritten);
  assert.equal(nextResult.ok, false);
  assert.equal(nextResult.seq, 3);
  assert.match(nextResult.reason, /prevHash/);
});

test("scopes chain independently and may interleave in storage order", () => {
  const a = chain(2, "user_a");
  const b = chain(2, "user_b");
  const interleaved = [a[0], b[0], a[1], b[1]];
  assert.equal(verifyAuditChain(interleaved).ok, true);
  // The scope-bound checker refuses a foreign event.
  const foreign = verifyAuditChainForScope("user_a", [a[0], b[1]]);
  assert.equal(foreign.ok, false);
  assert.equal(foreign.seq, 2);
});
