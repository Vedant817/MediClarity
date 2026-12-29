// DPDP consent capture (Goal 6/7): versioned grants/withdrawals with an
// audit-chain event per action. The version string is the exact policy
// text version presented at capture; bumping it requires users to
// re-grant (state reads as not-granted for the new version until they do).
import connectDB from "./db.ts";
import ConsentRecord, { type ConsentKind, type ConsentSource } from "@/models/consentRecord";
import { appendAuditEvent } from "./audit-log.ts";

export const CONSENT_POLICY_VERSION = "2026-12-13.v1";

export type ConsentStateEntry = {
  kind: ConsentKind;
  version: string;
  granted: boolean;
  capturedAt: string;
};

export async function recordConsent(
  userId: string,
  input: {
    kind: ConsentKind;
    granted: boolean;
    source: ConsentSource;
    ipHash?: string | null;
    userAgent?: string | null;
  },
): Promise<ConsentStateEntry> {
  await connectDB();
  const record = await ConsentRecord.create({
    userId,
    kind: input.kind,
    version: CONSENT_POLICY_VERSION,
    granted: input.granted,
    source: input.source,
    ipHash: input.ipHash ?? undefined,
    userAgent: input.userAgent?.slice(0, 512),
    capturedAt: new Date(),
  });
  await appendAuditEvent({
    scope: userId,
    action: input.granted ? "consent_granted" : "consent_withdrawn",
    actorId: userId,
    resourceType: "consent",
    resourceId: input.kind,
    metadata: { version: CONSENT_POLICY_VERSION, source: input.source },
    ipHash: input.ipHash ?? undefined,
    userAgent: input.userAgent ?? undefined,
  });
  return {
    kind: record.kind,
    version: record.version,
    granted: record.granted,
    capturedAt: record.capturedAt.toISOString(),
  };
}

/** Latest state per kind; kinds never captured read as not granted. */
export async function getConsentState(userId: string): Promise<ConsentStateEntry[]> {
  await connectDB();
  if (typeof userId !== "string" || !userId) throw new TypeError("userId must be a string");
  const records = await ConsentRecord.find({ userId: { $eq: userId } })
    .sort({ kind: 1, capturedAt: -1, _id: -1 })
    .lean();
  const latest = new Map<string, ConsentStateEntry>();
  for (const record of records) {
    if (!latest.has(record.kind)) {
      latest.set(record.kind, {
        kind: record.kind,
        version: record.version,
        granted: record.granted,
        capturedAt: new Date(record.capturedAt).toISOString(),
      });
    }
  }
  return [...latest.values()];
}

/**
 * True only when the user explicitly WITHDREW a kind at the current
 * policy version (never-granted is not withdrawal: first-run flows that
 * predate capture still work until the user makes a choice).
 */
export async function consentWithdrawn(userId: string, kind: ConsentKind): Promise<boolean> {
  if (typeof userId !== "string" || !userId) throw new TypeError("userId must be a string");
  await connectDB();
  const record = await ConsentRecord.findOne({ userId: { $eq: userId }, kind: { $eq: kind } })
    .sort({ capturedAt: -1, _id: -1 })
    .lean();
  return Boolean(record && !record.granted && record.version === CONSENT_POLICY_VERSION);
}

/**
 * True only when the CURRENT policy version was granted for this kind.
 * A grant recorded under an older version does not carry forward.
 * (Exported for future opt-in surfaces; enforcement today keys on
 * explicit withdrawal via consentWithdrawn.)
 */
export async function hasConsent(userId: string, kind: ConsentKind): Promise<boolean> {
  if (typeof userId !== "string" || !userId) throw new TypeError("userId must be a string");
  await connectDB();
  const record = await ConsentRecord.findOne({ userId: { $eq: userId }, kind: { $eq: kind } })
    .sort({ capturedAt: -1, _id: -1 })
    .lean();
  return Boolean(record?.granted && record.version === CONSENT_POLICY_VERSION);
}
