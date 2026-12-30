// P6 T2.14: the tamper-evident audit chain.
//
// Each event commits to the previous one:
//   hash = SHA-256(prevHash || canonicalJSON({scope, seq, action, actor, ...}))
// Canonical JSON sorts object keys, so the same event always hashes the same.
// Verification walks the stored order per scope and reports the exact seq of
// the first break: a modified event, a deleted one (a seq gap) or a reordered
// pair all fail there.

import { createHash } from "node:crypto";

export const GENESIS_HASH = "0".repeat(64);

export type ChainedAuditEvent = {
  scope: string;
  seq: number;
  prevHash: string;
  hash: string;
  action: string;
  actorId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string | Date;
};

export type ChainVerification =
  | { ok: true; scope: string; count: number; head: string }
  | { ok: false; scope: string; seq: number; reason: string };

/** JSON with object keys sorted, so equal data always yields equal text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(",")}}`;
}

export function auditEventHash(event: Omit<ChainedAuditEvent, "hash">): string {
  const payload = canonicalJson({
    scope: event.scope,
    seq: event.seq,
    action: event.action,
    actorId: event.actorId ?? null,
    resourceType: event.resourceType ?? null,
    resourceId: event.resourceId ?? null,
    metadata: event.metadata ?? {},
    createdAt: event.createdAt instanceof Date ? event.createdAt.toISOString() : event.createdAt,
  });
  return createHash("sha256").update(`${event.prevHash}${payload}`).digest("hex");
}

/**
 * Verify events in stored order. Events of different scopes may be
 * interleaved; the chain is checked per scope.
 */
export function verifyAuditChain(events: ChainedAuditEvent[]): ChainVerification {
  const heads = new Map<string, { seq: number; hash: string }>();
  for (const event of events) {
    const scope = event.scope;
    const head = heads.get(scope) ?? { seq: 0, hash: GENESIS_HASH };
    const expectedSeq = head.seq + 1;
    if (event.seq !== expectedSeq) {
      return {
        ok: false,
        scope,
        seq: expectedSeq,
        reason:
          event.seq < expectedSeq
            ? `seq ${event.seq} repeats or reorders an earlier event`
            : `seq ${expectedSeq} is missing`,
      };
    }
    if (event.prevHash !== head.hash) {
      return { ok: false, scope, seq: event.seq, reason: "prevHash does not match the head" };
    }
    const expectedHash = auditEventHash(event);
    if (event.hash !== expectedHash) {
      return { ok: false, scope, seq: event.seq, reason: "hash does not match the content" };
    }
    heads.set(scope, { seq: event.seq, hash: event.hash });
  }
  const [scope, head] = [...heads].sort(([a], [b]) => a.localeCompare(b))[0] ?? [
    "",
    { seq: 0, hash: GENESIS_HASH },
  ];
  return { ok: true, scope, count: head.seq, head: head.hash };
}

/** One scope at a time, for the CLI: the same rules, with the scope named. */
export type ChainExpectation = {
  /** The recorded event count (the WORM-exported head's seq). */
  count?: number;
  /** The recorded head hash. */
  head?: string;
};

export function verifyAuditChainForScope(
  scope: string,
  events: ChainedAuditEvent[],
  expected?: ChainExpectation,
): ChainVerification {
  const foreign = events.find((event) => event.scope !== scope);
  if (foreign) return { ok: false, scope, seq: foreign.seq, reason: "event from another scope" };
  const result = verifyAuditChain(events);
  if (!result.ok || !expected) return result;

  // A truncated tail is still a valid chain on its own; only the recorded
  // count/head from WORM storage can prove that the last event is missing.
  if (expected.count != null && result.count !== expected.count) {
    return {
      ok: false,
      scope,
      seq: expected.count > result.count ? result.count + 1 : expected.count + 1,
      reason:
        expected.count > result.count
          ? "chain is shorter than the recorded head"
          : "chain is longer than the recorded head",
    };
  }
  if (expected.head && result.head !== expected.head) {
    return {
      ok: false,
      scope,
      seq: result.count,
      reason: "head hash does not match the recorded head",
    };
  }
  return result;
}
