import { logger } from "@/lib/logger";
import { track } from "@/lib/analytics";
import { upgradeRequired } from "@/lib/paywall";
import { clientEnv } from "../../../lib/env.ts";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { consumeAiBudget } from "@/lib/ai-budget";
import { createShareToken, writeAuditLog } from "@/lib/share";
import {
  hashSharePasscode,
  MAX_SHARE_VIEWS,
  MAX_WATERMARK_LENGTH,
  sanitizeWatermarkLabel,
  validatePasscodeInput,
} from "@/lib/share-security";
import { tenantRepos } from "@/server/repositories";
import { suggestOrgans } from "@/lib/anatomy/organ-keywords.ts";
import { refineOrgansWithLLM, resolveVisualizations } from "@/lib/anatomy/organ-llm.ts";

const createShareSchema = z.object({
  reportId: z.string().min(1),
  email: z.string().email().optional().or(z.literal("")),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  pin: z
    .object({
      kind: z.enum(["pin6", "birth_year"]),
      value: z.string(),
    })
    .optional(),
  maxViews: z.number().int().min(1).max(MAX_SHARE_VIEWS).optional(),
  watermarkLabel: z.string().trim().max(MAX_WATERMARK_LENGTH).optional(),
});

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
    .select({ _id: 1 })
    .lean();
  if (!report) return Response.json({ error: "Report not found" }, { status: 404 });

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

  // Snapshot visualizations so viewers see exactly what the owner approved.
  // Best-effort: share creation must never fail because of it.
  try {
    const full = await tenantRepos(userId).reports.findOne({ _id: report._id, userId }).lean();
    if (full && (!full.visualizations || full.visualizations.length === 0) && entitlements.trends) {
      const labs = await tenantRepos(userId)
        .labs.find({ reportId: full._id, userId })
        .select({ canonicalName: 1, test: 1, flag: 1 })
        .lean();
      const text = `${full.summary ?? ""}\n\n${full.ocr ?? ""}`;
      const { suggestions } = await resolveVisualizations({
        deterministic: suggestOrgans(
          labs.map((lab) => ({ canonicalName: lab.canonicalName, test: lab.test, flag: lab.flag })),
          text,
        ),
        // Budget+consent gated like /api/visualize (Tech recheck F-SU-43):
        // without this the refine LLM call bypasses both the monthly cap
        // and ai_processing consent on every uncached share.
        refine: async () => {
          await consumeAiBudget(userId, 1);
          return refineOrgansWithLLM(text);
        },
      });
      if (suggestions.length > 0) {
        await tenantRepos(userId).reports.updateOne(
          { _id: full._id, userId },
          { $set: { visualizations: suggestions.map((s) => ({ ...s, computedAt: new Date() })) } },
        );
      }
    }
  } catch (error) {
    logger.error({ err: error }, "Share visualization snapshot failed");
  }

  const baseUrl = clientEnv.NEXT_PUBLIC_APP_URL || new URL(request.url).origin;
  return Response.json({
    url: `${baseUrl}/share/${token}`,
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
