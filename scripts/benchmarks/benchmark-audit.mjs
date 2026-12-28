// Audit benchmark: hash-chained log vs a plain append-only log.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-audit.mjs
//
// For a chain of events, every single-event tamper is applied (modify,
// delete a middle event, swap adjacent events) and each verifier is asked
// whether it notices. A plain log has no verifier to notice anything.

import {
  auditEventHash,
  GENESIS_HASH,
  verifyAuditChainForScope,
} from "../../src/lib/audit-chain.ts";

const SCOPE = "user_bench";
const LENGTH = 5;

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

const original = makeChain(LENGTH);
const tampers = [];
for (let index = 0; index < LENGTH; index += 1) {
  const modified = structuredClone(original);
  modified[index].metadata = { changed: true };
  tampers.push({ kind: `modify event ${index + 1}`, events: modified });

  const deleted = original.filter((_, position) => position !== index);
  tampers.push({ kind: `delete event ${index + 1}`, events: deleted });
}
for (let index = 1; index < LENGTH; index += 1) {
  const swapped = structuredClone(original);
  [swapped[index - 1], swapped[index]] = [swapped[index], swapped[index - 1]];
  tampers.push({ kind: `swap ${index} and ${index + 1}`, events: swapped });
}

// A plain log has nothing to check, so every tamper passes as valid.
const plainDetected = tampers.filter(() => false).length;
const chainDetected = tampers.filter(
  (tamper) => verifyAuditChainForScope(SCOPE, tamper.events).ok === false,
).length;
// With the head recorded in WORM storage, a truncated tail is detectable too.
const recorded = { count: LENGTH, head: original[LENGTH - 1].hash };
const chainWithHeadDetected = tampers.filter(
  (tamper) => verifyAuditChainForScope(SCOPE, tamper.events, recorded).ok === false,
).length;

function time(fn, iterations = 5000) {
  for (let index = 0; index < 100; index += 1) fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn();
  return Number((((performance.now() - start) / iterations) * 1000).toFixed(2));
}

console.table([
  {
    approach: "plain append-only log",
    "tampers detected": `${plainDetected}/${tampers.length}`,
    usPerVerify: "n/a (no verifier)",
    decision: "DISCARD",
  },
  {
    approach: "hash chain + verifier",
    "tampers detected": `${chainDetected}/${tampers.length}`,
    usPerVerify: time(() => verifyAuditChainForScope(SCOPE, original)),
    decision: "KEEP",
  },
  {
    approach: "hash chain + recorded head",
    "tampers detected": `${chainWithHeadDetected}/${tampers.length}`,
    usPerVerify: time(() => verifyAuditChainForScope(SCOPE, original, recorded)),
    decision: "KEEP (WORM head required)",
  },
]);

// Scalability: verification is O(n) by construction (one hash per event).
// Measured at two sizes so the growth is shown, not assumed.
for (const length of [1000, 10000]) {
  const events = makeChain(length);
  const start = performance.now();
  const result = verifyAuditChainForScope(SCOPE, events);
  const elapsed = performance.now() - start;
  console.log(`${length} events: ${elapsed.toFixed(1)}ms ok=${result.ok}`);
}
