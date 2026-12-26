import { serverEnv } from "./env.ts";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { Types } from "mongoose";
import connectDB from "@/lib/db";
import { isValidShareToken } from "@/lib/share-token";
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

export async function readPublicShare(token: string) {
  if (!isValidShareToken(token)) return null;
  await connectDB();

  const share = await VaultShare.findOne({
    tokenHash: hashShareToken(token),
    expiresAt: { $gt: new Date() },
    revokedAt: null,
  })
    .lean<IVaultShare & { _id: Types.ObjectId }>()
    .exec();
  if (!share) return null;

  const [report, labs, brand] = await Promise.all([
    // The recipient gets the rendered summary and the visualizations; the
    // document storage URL and the ObjectId array of lab rows have no renderer
    // on this page, so they never leave the database.
    Report.findById(share.reportId).select({ userId: 0, ocr: 0, fileUrl: 0, labResults: 0 }).lean(),
    // Narrow projection: the share page is a public-by-design surface, so the
    // query returns only what a recipient may see. The owner's userId and the
    // internal row ids stay in the database - `_id: 0` is required because an
    // inclusion projection returns `_id` by default. `original` is included on
    // purpose: the page shows the values exactly as the lab printed them.
    LabResult.find({ reportId: share.reportId })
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
  const visualizations = resolvePublicVisualizations(
    { summary: report.summary, visualizations: report.visualizations },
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
