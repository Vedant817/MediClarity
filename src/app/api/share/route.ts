import { track } from "@/lib/analytics";
import { upgradeRequired } from "@/lib/paywall";
import { clientEnv } from "../../../lib/env.ts";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { createShareToken, writeAuditLog } from "@/lib/share";
import {
  hashSharePasscode,
  MAX_SHARE_VIEWS,
  MAX_WATERMARK_LENGTH,
  sanitizeWatermarkLabel,
  validatePasscodeInput,
} from "@/lib/share-security";
import { tenantRepos } from "@/server/repositories";

const createShareSchema = z.object({
  reportId: z.string().min(1),
  email: z.string().email().optional().or(z.literal("")),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  // S02: selected lab rows only (absent/empty = whole report).
  labIds: z
    .array(z.string().regex(/^[0-9a-fA-F]{24}$/))
    .max(250)
    .optional(),
  revisionPolicy: z.enum(["live", "pinned"]).optional(),
  pin: z
    .object({
      kind: z.enum(["pin6", "birth_year"]),
      value: z.string(),
    })
    .optional(),
  maxViews: z.number().int().min(1).max(MAX_SHARE_VIEWS).optional(),
  watermarkLabel: z.string().trim().max(MAX_WATERMARK_LENGTH).optional(),
});

/** S01: the owner's share list. Read-only after downgrade; never exposes token material. */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const shares = await tenantRepos(userId)
    .shares.find({ ownerId: userId })
    .select(
      "reportId sharedWithEmail expiresAt revokedAt viewCount maxViews pinHash pinKind lockedUntil labIds revisionPolicy createdAt",
    )
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  const now = new Date();
  return Response.json({
    shares: shares.map((share) => ({
      id: String(share._id),
      reportId: String(share.reportId),
      recipientLabel: share.sharedWithEmail ?? "Anyone with the link",
      expiresAt: share.expiresAt,
      revokedAt: share.revokedAt ?? null,
      viewCount: share.viewCount ?? 0,
      maxViews: share.maxViews ?? null,
      hasPin: Boolean(share.pinHash),
      pinKind: share.pinKind ?? null,
      labSelection: share.labIds?.length
        ? `${share.labIds.length} selected results`
        : "All results",
      revisionPolicy: share.revisionPolicy ?? "live",
      status: share.revokedAt
        ? "revoked"
        : share.expiresAt <= now
          ? "expired"
          : share.lockedUntil && share.lockedUntil > now
            ? "locked"
            : share.maxViews != null && (share.viewCount ?? 0) >= share.maxViews
              ? "view_limit_reached"
              : "active",
      createdAt: share.createdAt,
    })),
  });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = createShareSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid share request" }, { status: 400 });

  let pinHash: string | undefined;
  let pinKind: "pin6" | "birth_year" | undefined;
  if (parsed.data.pin) {
    const check = validatePasscodeInput(parsed.data.pin.kind, parsed.data.pin.value);
    if (!check.ok) {
      return Response.json({ error: check.error }, { status: 400 });
    }
    pinHash = hashSharePasscode(check.value);
    pinKind = parsed.data.pin.kind;
  }

  const watermarkLabel = sanitizeWatermarkLabel(parsed.data.watermarkLabel);

  const entitlements = await getEntitlements(userId);
  if (!entitlements.share) {
    void track("paywall_shown", { feature: "share" }, { distinctId: userId });
    return upgradeRequired("share", "Sharing requires Pro");
  }

  if (!/^[0-9a-fA-F]{24}$/.test(parsed.data.reportId)) {
    return Response.json({ error: "Report not found" }, { status: 404 });
  }
  await connectDB();
  const report = await tenantRepos(userId)
    .reports.findOne({ _id: parsed.data.reportId, userId })
    .select({ _id: 1, labsVersion: 1 })
    .lean();
  if (!report) return Response.json({ error: "Report not found" }, { status: 404 });

  // S02: every selected lab must belong to this report (owner-scoped).
  let labIds: string[] = [];
  if (parsed.data.labIds?.length) {
    const owned = await tenantRepos(userId)
      .labs.find({ _id: { $in: parsed.data.labIds }, reportId: report._id, userId })
      .select("_id")
      .lean();
    if (owned.length !== new Set(parsed.data.labIds).size) {
      return Response.json(
        {
          error: "Some selected results do not belong to this report",
          code: "INVALID_LAB_SELECTION",
        },
        { status: 400 },
      );
    }
    labIds = [...new Set(parsed.data.labIds)];
  }
  const revisionPolicy = parsed.data.revisionPolicy ?? "live";

  const { token, tokenHash } = createShareToken();
  const expiresAt = new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000);
  const share = await tenantRepos(userId).shares.create({
    reportId: report._id,
    ownerId: userId,
    sharedWithEmail: parsed.data.email || undefined,
    tokenHash,
    expiresAt,
    ...(pinHash ? { pinHash, pinKind } : {}),
    ...(parsed.data.maxViews !== undefined ? { maxViews: parsed.data.maxViews } : {}),
    ...(watermarkLabel ? { watermarkLabel } : {}),
    ...(labIds.length ? { labIds } : {}),
    revisionPolicy,
    ...(revisionPolicy === "pinned" ? { pinnedLabsVersion: report.labsVersion ?? 0 } : {}),
  });

  await writeAuditLog({
    actorId: userId,
    action: "share",
    resourceId: String(report._id),
    resourceType: "report",
    metadata: {
      shareId: String(share._id),
      expiresAt,
      hasPin: Boolean(pinHash),
      ...(pinKind ? { pinKind } : {}),
      ...(parsed.data.maxViews !== undefined ? { maxViews: parsed.data.maxViews } : {}),
    },
  });

  const baseUrl = (clientEnv.NEXT_PUBLIC_APP_URL || new URL(request.url).origin).replace(
    /\/+$/,
    "",
  );
  return Response.json({
    id: String(share._id),
    url: `${baseUrl}/share/${token}`,
    labSelection: labIds.length ? `${labIds.length} selected results` : "All results",
    revisionPolicy,
    expiresAt,
    hasPin: Boolean(pinHash),
    ...(pinKind ? { pinKind } : {}),
    ...(parsed.data.maxViews !== undefined ? { maxViews: parsed.data.maxViews } : {}),
    ...(watermarkLabel ? { watermarkLabel } : {}),
  });
}

export async function DELETE(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const shareId = new URL(request.url).searchParams.get("id");
  if (!shareId) return Response.json({ error: "Share id is required" }, { status: 400 });

  if (!/^[0-9a-fA-F]{24}$/.test(shareId)) {
    return Response.json({ error: "Share not found" }, { status: 404 });
  }
  await connectDB();
  const share = await tenantRepos(userId).shares.findOneAndUpdate(
    { _id: shareId, ownerId: userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { new: true },
  );
  if (!share) return Response.json({ error: "Share not found" }, { status: 404 });
  await writeAuditLog({
    actorId: userId,
    action: "revoke",
    resourceId: shareId,
    resourceType: "share",
  });
  return Response.json({ revoked: true });
}
