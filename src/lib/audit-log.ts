// P6 T2.14: append one event to a scope's audit chain.
//
// The head is read, the event's hash commits to it, and the insert carries a
// unique (scope, seq) index. If another writer took that position first, the
// insert fails with E11000 and we re-read the head and retry, so the chain is
// always serialized without a lock or a counter document.

import connectDB from "@/lib/db";
import AuditLog, { type AuditAction } from "@/models/auditLog";
import { auditEventHash, GENESIS_HASH } from "@/lib/audit-chain";

const MAX_ATTEMPTS = 8;

export type AppendAuditInput = {
  /** Tenant boundary; the user id for now ("public" for anonymous share views). */
  scope: string;
  action: AuditAction;
  actorId?: string | null;
  resourceType: string;
  resourceId: string;
  metadata?: Record<string, unknown>;
  ipHash?: string | null;
  userAgent?: string | null;
};

export async function appendAuditEvent(
  input: AppendAuditInput,
): Promise<{ seq: number; hash: string }> {
  await connectDB();
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const head = await AuditLog.findOne({ scope: input.scope, seq: { $exists: true } })
      .sort({ seq: -1 })
      .select({ seq: 1, hash: 1 })
      .lean<{ seq: number; hash: string }>();
    const seq = (head?.seq ?? 0) + 1;
    const prevHash = head?.hash ?? GENESIS_HASH;
    const createdAt = new Date();
    const event = {
      scope: input.scope,
      seq,
      prevHash,
      action: input.action,
      actorId: input.actorId ?? undefined,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      metadata: input.metadata ?? {},
      createdAt,
      ipHash: input.ipHash ?? undefined,
      userAgent: input.userAgent?.slice(0, 512),
    };
    const hash = auditEventHash(event);
    try {
      await AuditLog.create({ ...event, hash });
      return { seq, hash };
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      // Someone else took this seq; re-read the head and try again.
    }
  }
  throw new Error("Audit chain head could not be advanced");
}
