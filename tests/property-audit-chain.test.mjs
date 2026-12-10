// Property tests for the audit chain (T2.14): every single-event tamper is
// detected at the exact seq, and a truncated tail is only caught against the
// recorded head. The small domain is enumerated exhaustively (a bounded proof);
// fast-check covers longer random chains.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { auditEventHash, GENESIS_HASH, verifyAuditChainForScope } from "../src/lib/audit-chain.ts";

const SCOPE = "user_prop";

function makeChain(length) {
  const events = [];
  let prevHash = GENESIS_HASH;
  for (let seq = 1; seq <= length; seq += 1) {
    const event = {
      scope: SCOPE,
      seq,
      prevHash,
      action: "view",
      actorId: SCOPE,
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

const verify = (events, expected) => verifyAuditChainForScope(SCOPE, events, expected);

test("any untampered chain verifies", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 8 }), (length) => {
      const result = verify(makeChain(length));
      return result.ok === true && result.count === length;
    }),
    { numRuns: 50 },
  );
});

test("modifying any event is detected at its own seq", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 6 }), fc.nat(), (length, rawIndex) => {
      const events = makeChain(length);
      const index = rawIndex % length;
      events[index] = { ...events[index], metadata: { tampered: rawIndex } };
      const result = verify(events);
      return result.ok === false && result.seq === index + 1;
    }),
    { numRuns: 100 },
  );
});

test("deleting a non-final event is detected at the missing seq", () => {
  fc.assert(
    fc.property(fc.integer({ min: 2, max: 6 }), fc.nat(), (length, rawIndex) => {
      const events = makeChain(length);
      const index = rawIndex % (length - 1); // never the tail
      events.splice(index, 1);
      const result = verify(events);
      return result.ok === false && result.seq === index + 1;
    }),
    { numRuns: 100 },
  );
});

test("reordering adjacent events is detected", () => {
  fc.assert(
    fc.property(fc.integer({ min: 2, max: 6 }), fc.nat(), (length, rawIndex) => {
      const events = makeChain(length);
      const index = 1 + (rawIndex % (length - 1));
      [events[index - 1], events[index]] = [events[index], events[index - 1]];
      return verify(events).ok === false;
    }),
    { numRuns: 100 },
  );
});

test("a truncated tail is invisible to the chain alone, but not to the recorded head", () => {
  fc.assert(
    fc.property(fc.integer({ min: 2, max: 8 }), (length) => {
      const events = makeChain(length);
      const recorded = { count: length, head: events[events.length - 1].hash };
      const truncated = events.slice(0, -1);
      // Documented blind spot: a prefix is itself a valid chain.
      assert.equal(verify(truncated).ok, true);
      const checked = verify(truncated, recorded);
      assert.equal(checked.ok, false);
      assert.equal(checked.seq, length);
      return true;
    }),
    { numRuns: 30 },
  );
});

test("bounded exhaustive proof: every single-event tamper of chains of length 1-3", () => {
  for (let length = 1; length <= 3; length += 1) {
    const original = makeChain(length);
    const recorded = { count: length, head: original[length - 1].hash };
    assert.equal(verify(original, recorded).ok, true);

    // Modify each event.
    for (let index = 0; index < length; index += 1) {
      const tampered = structuredClone(original);
      tampered[index].metadata = { changed: true };
      const result = verify(tampered);
      assert.equal(result.ok, false, `modify ${index}`);
      assert.equal(result.seq, index + 1, `modify ${index}`);
    }
    // Delete each event; the tail needs the recorded head, the rest is direct.
    for (let index = 0; index < length; index += 1) {
      const tampered = original.filter((_, position) => position !== index);
      if (index === length - 1) {
        assert.equal(verify(tampered).ok, true);
        const result = verify(tampered, recorded);
        assert.equal(result.ok, false);
        assert.equal(result.seq, length);
      } else {
        const result = verify(tampered);
        assert.equal(result.ok, false, `delete ${index}`);
        assert.equal(result.seq, index + 1, `delete ${index}`);
      }
    }
  }
});
