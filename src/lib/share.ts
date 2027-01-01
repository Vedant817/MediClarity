import { serverEnv } from "./env.ts";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { Types } from "mongoose";
import connectDB from "@/lib/db";
import { isValidShareToken } from "@/lib/share-token";
import { isShareLocked, type SharePinKind, verifyShareUnlockCookie } from "./share-security.ts";
import { type AuditAction } from "@/models/auditLog";
import { appendAuditEvent } from "@/lib/audit-log";
import LabResult, { type ILabResult } from "@/models/labResult";
import LabCorrection from "@/models/labCorrection";
import { resolvePublicVisualizations } from "@/lib/anatomy/share-visualize";
import LabBrand from "@/models/labBrand";
import Report from "@/models/report";
import VaultShare, { type IVaultShare } from "@/models/vaultShare";

export function createShareToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashShareToken(token) };
}

export function hashShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hashAuditIp(ip: string | null): string | undefined {
  if (!ip) return undefined;
  const key = serverEnv.AUDIT_HASH_SECRET;
  if (!key) return undefined;
  return createHmac("sha256", key).update(ip).digest("hex");
}

export type PublicShareStatus = "ready" | "pin_required" | "locked" | "view_limit_reached";

export type PublicShareMetadata = {
  shareId: string;
  status: PublicShareStatus;
  hasPin: boolean;
  pinKind: SharePinKind | null;
  locked: boolean;
  lockedUntil: Date | null;
  expiresAt: Date;
  maxViews: number | null;
  viewCount: number;
  viewLimitReached: boolean;
  watermarkLabel: string | null;
};

export type ReadPublicShareOptions = {
  unlockCookie?: string | null;
  recordView?: boolean;
  now?: Date;
};

function verifyUnlockForShare(
  tokenHash: string,
  unlockCookie: string | null | undefined,
  nowMs: number,
): boolean {
  return verifyShareUnlockCookie(
    unlockCookie,
    tokenHash,
    serverEnv.AUDIT_HASH_SECRET,
    nowMs,
    serverEnv.AUDIT_HASH_SECRET_PREVIOUS,
  );
}

/**
 * Read only share gate metadata without querying Report, LabResult, or any PHI.
 * Safe to call before PIN verification.
 */
export async function readPublicShareMetadata(
  token: string,
  options?: { unlockCookie?: string | null; now?: Date },
): Promise<PublicShareMetadata | null> {
  if (!isValidShareToken(token)) return null;
  await connectDB();

  const now = options?.now ?? new Date();
  const tokenHash = hashShareToken(token);
  const share = await VaultShare.findOne({
    tokenHash,
    expiresAt: { $gt: now },
    revokedAt: null,
  })
    .select({
      _id: 1,
      expiresAt: 1,
      pinHash: 1,
      pinKind: 1,
      lockedUntil: 1,
      maxViews: 1,
      viewCount: 1,
      watermarkLabel: 1,
    })
    .lean<{
      _id: Types.ObjectId;
      expiresAt: Date;
      pinHash?: string;
      pinKind?: SharePinKind;
      lockedUntil?: Date | null;
      maxViews?: number | null;
      viewCount?: number;
      watermarkLabel?: string;
    }>()
    .exec();

  if (!share) return null;

  const hasPin = Boolean(share.pinHash);
  const locked = isShareLocked(share, now);
  const maxViews = share.maxViews ?? null;
  const viewCount = share.viewCount ?? 0;
  const viewLimitReached = maxViews !== null && viewCount >= maxViews;
  const unlocked = !hasPin || verifyUnlockForShare(tokenHash, options?.unlockCookie, now.getTime());

  let status: PublicShareStatus = "ready";
  if (viewLimitReached) {
    status = "view_limit_reached";
  } else if (hasPin && !unlocked) {
    status = locked ? "locked" : "pin_required";
  }

  return {
    shareId: String(share._id),
    status,
    hasPin,
    pinKind: share.pinKind ?? null,
    locked,
    lockedUntil: share.lockedUntil ?? null,
    expiresAt: share.expiresAt,
    maxViews,
    viewCount,
    viewLimitReached,
    watermarkLabel: share.watermarkLabel ?? null,
  };
}

/**
 * Atomically record a share view when `maxViews` is unset or `viewCount < maxViews`.
 * Returns `false` if the share is unavailable or the view limit has been reached.
 */
export async function recordShareView(
  shareId: string | Types.ObjectId,
  now: Date = new Date(),
): Promise<boolean> {
  await connectDB();
  const updated = await VaultShare.findOneAndUpdate(
    {
      _id: shareId,
      expiresAt: { $gt: now },
      revokedAt: null,
      $or: [
        { maxViews: null },
        { maxViews: { $exists: false } },
        { $expr: { $lt: [{ $ifNull: ["$viewCount", 0] }, "$maxViews"] } },
      ],
    },
    { $inc: { viewCount: 1 } },
    { new: true },
  )
    .select({ _id: 1 })
    .lean()
    .exec();
  return Boolean(updated);
}

export async function readPublicShare(token: string, options?: ReadPublicShareOptions) {
  if (!isValidShareToken(token)) return null;
  await connectDB();

  const now = options?.now ?? new Date();
  const tokenHash = hashShareToken(token);
  const shareDoc = await VaultShare.findOne({
    tokenHash,
    expiresAt: { $gt: now },
    revokedAt: null,
  })
    .lean<IVaultShare & { _id: Types.ObjectId }>()
    .exec();
  if (!shareDoc) return null;

  // Fail closed when PIN-protected unless a valid unlock cookie is presented.
  if (shareDoc.pinHash && !verifyUnlockForShare(tokenHash, options?.unlockCookie, now.getTime())) {
    return null;
  }

  if (options?.recordView !== false) {
    const allowed = await recordShareView(shareDoc._id, now);
    if (!allowed) return null;
  } else if (
    shareDoc.maxViews !== undefined &&
    shareDoc.maxViews !== null &&
    (shareDoc.viewCount ?? 0) >= shareDoc.maxViews
  ) {
    return null;
  }

  // Strip pinHash before returning the share record to callers.
  const { pinHash: _pinHash, ...share } = shareDoc;
  void _pinHash;

  const [report, labs, brand] = await Promise.all([
    // The recipient gets the rendered summary and the visualizations; the
    // document storage URL and the ObjectId array of lab rows have no renderer
    // on this page, so they never leave the database.
    Report.findOne({ _id: share.reportId, userId: share.ownerId })
      .select({
        userId: 0,
        ocr: 0,
        visualizations: 0,
        fileUrl: 0,
        storageId: 0,
        storageResourceType: 0,
        fileHash: 0,
        labResults: 0,
      })
      .lean(),
    // Narrow projection: the share page is a public-by-design surface, so the
    // query returns only what a recipient may see. The owner's userId and the
    // internal row ids stay in the database - `_id: 0` is required because an
    // inclusion projection returns `_id` by default. `original` is included on
    // purpose: the page shows the values exactly as the lab printed them.
    // S02: a selected-results share only ever exposes its chosen rows.
    LabResult.find({
      reportId: share.reportId,
      userId: share.ownerId,
      ...(share.labIds?.length ? { _id: { $in: share.labIds } } : {}),
    })
      .select({
        canonicalName: 1,
        test: 1,
        value: 1,
        unit: 1,
        refMin: 1,
        refMax: 1,
        flag: 1,
        date: 1,
        sourceLab: 1,
        referenceRangeSource: 1,
        labMarkedCritical: 1,
        refText: 1,
        bandLabel: 1,
        flagAsPrinted: 1,
        flagDiscrepancy: 1,
        original: 1,
        ucumUnit: 1,
        canonicalValue: 1,
        // Provenance tier so a corrected row displays its corrected value
        // instead of the printed original (lab-display policy).
        confidence: 1,
        normalization: 1,
      })
      .sort({ canonicalName: 1 })
      .lean<ILabResult[]>(),
    LabBrand.findOne({ userId: share.ownerId })
      // `_id: 0`: nothing renders a brand id, and an inclusion projection
      // would return it by default.
      .select({ _id: 0, organizationName: 1, logoUrl: 1, accentColor: 1 })
      .lean(),
  ]);
  if (!report) return null;
  // S02 pinned policy: a correction after sharing pauses the link
  // (recipient sees the generic unavailable state) until re-shared.
  if (
    share.revisionPolicy === "pinned" &&
    (report.labsVersion ?? 0) !== (share.pinnedLabsVersion ?? 0)
  ) {
    return null;
  }
  const visualizations = resolvePublicVisualizations(
    { summary: report.summary },
    labs.map((lab) => ({
      canonicalName: lab.canonicalName,
      test: lab.test,
      flag: lab.flag,
    })),
  );
  const correctionCounts = await LabCorrection.aggregate([
    { $match: { reportId: share.reportId, userId: share.ownerId, state: { $ne: "pending" } } },
    { $group: { _id: "$labResultId", count: { $sum: 1 } } },
  ]);
  const countByLab = new Map(correctionCounts.map((c) => [String(c._id), c.count]));
  // _id is selected only to attach correction counts; it is stripped
  // here so internal row ids never leave this function (share design).
  const labsWithCounts = labs.map((lab) => {
    const { _id, ...rest } = lab;
    return { ...rest, correctionCount: countByLab.get(String(_id)) ?? 0 };
  });
  return { share, report, labs: labsWithCounts, brand, visualizations };
}

export async function writeAuditLog(input: {
  actorId?: string;
  action: AuditAction;
  resourceId: string;
  resourceType: "report" | "lab" | "share";
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}) {
  await appendAuditEvent({
    scope: input.actorId ?? "public",
    actorId: input.actorId ?? null,
    action: input.action,
    resourceId: input.resourceId,
    resourceType: input.resourceType,
    ipHash: hashAuditIp(input.ip ?? null),
    userAgent: input.userAgent ?? null,
    metadata: input.metadata,
  });
}
