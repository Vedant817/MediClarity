// B04 scoped operation receipts: claim-before-effect idempotency for
// side-effecting operations, with the same semantics proven for lab
// corrections (C03): one outcome per (user, scope, key); a changed
// payload under a used key conflicts; a completed receipt blocks the
// effect from repeating after a crash between effect and finalize;
// an expired or failed claim can be reclaimed by its next owner.
import { createHash } from "node:crypto";
import { tenantRepos } from "@/server/repositories";
import { logger } from "./logger.ts";

export function operationFingerprint(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export type OperationClaim =
  | { status: "claimed"; receiptId: string; reclaimed: boolean }
  | { status: "completed" | "conflict" | "in-flight"; receiptId?: string };

export async function claimOperation(input: {
  userId: string;
  scope: string;
  operationKey: string;
  fingerprint: string;
  leaseMs: number;
}): Promise<OperationClaim> {
  const repo = tenantRepos(input.userId).operationReceipts;
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + input.leaseMs);
  // Fast path first (does not depend on unique-index build timing);
  // the E11000 catch below covers the true concurrent-insert race.
  const prior = await repo.findOne({ scope: input.scope, operationKey: input.operationKey }).lean();
  if (!prior) {
    try {
      const created = await repo.create({
        userId: input.userId,
        scope: input.scope,
        operationKey: input.operationKey,
        fingerprint: input.fingerprint,
        state: "claimed",
        leaseExpiresAt,
      });
      return { status: "claimed", receiptId: String(created._id), reclaimed: false };
    } catch (err) {
      if ((err as { code?: unknown }).code !== 11000) throw err;
    }
  }
  const existing = await repo
    .findOne({ scope: input.scope, operationKey: input.operationKey })
    .lean();
  if (!existing) return { status: "in-flight" };
  const receiptId = String(existing._id);
  if (existing.fingerprint !== input.fingerprint) {
    return { status: "conflict", receiptId };
  }
  if (existing.state === "completed") return { status: "completed", receiptId };
  const reclaimable =
    existing.state === "failed" ||
    (existing.leaseExpiresAt != null && new Date(existing.leaseExpiresAt) <= now);
  if (!reclaimable) return { status: "in-flight", receiptId };
  const result = await repo.updateOne(
    {
      _id: existing._id,
      state: existing.state,
      leaseExpiresAt: existing.leaseExpiresAt,
    },
    { $set: { state: "claimed", leaseExpiresAt } },
  );
  return result.matchedCount
    ? { status: "claimed", receiptId, reclaimed: true }
    : { status: "in-flight", receiptId };
}

/** Best-effort: a lost completion mark only risks a duplicate effect, never data loss. */
export async function completeOperation(
  userId: string,
  receiptId: string,
  resultRef?: string,
): Promise<boolean> {
  try {
    const result = await tenantRepos(userId).operationReceipts.updateOne(
      { _id: receiptId, userId },
      {
        $set: {
          state: "completed",
          ...(resultRef ? { resultRef } : {}),
        },
      },
    );
    return Boolean(result.matchedCount);
  } catch (err) {
    logger.warn({ err }, "operation receipt completion deferred");
    return false;
  }
}

export async function failOperation(userId: string, receiptId: string): Promise<void> {
  await tenantRepos(userId)
    .operationReceipts.updateOne({ _id: receiptId, userId }, { $set: { state: "failed" } })
    .catch(() => undefined);
}
