import { createHash } from "node:crypto";
import { after, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateAndMeterApiKey } from "@/lib/api-keys";
import { assertSafeCallbackUrl, createApiJob, processApiJob } from "@/lib/lab-jobs";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { recordLabUsage } from "@/lib/stripe";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { serverEnv } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createJobSchema = z
  .object({
    documentUrl: z.string().url().max(2000),
    sourceLab: z.string().trim().max(160).optional(),
    sourceCountry: z.string().trim().max(80).optional(),
    reportDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "reportDate must use YYYY-MM-DD")
      .optional(),
    callbackUrl: z.string().url().max(2000).optional(),
  })
  .strict();

/**
 * Async Lab API: queue a document for structuring. Returns 201 with the
 * job id (and the one-time webhook signing secret when callbackUrl is
 * set). Replaying the same Idempotency-Key returns the existing job.
 */
export async function POST(request: Request) {
  if (!isFeatureEnabled("labApi")) return featureDisabledResponse("labApi");
  const authorization = await authenticateAndMeterApiKey(
    request.headers.get("x-api-key"),
    "/api/v1/jobs",
  );
  if (!authorization.ok)
    return NextResponse.json({ error: authorization.error }, { status: authorization.status });

  const parsed = createJobSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid job payload", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  await connectDB();
  let stripeCustomerId: string | undefined;
  if (!authorization.sandbox) {
    const subscription = await tenantRepos(authorization.apiKey.userId)
      .subscriptions.findOne({
        plan: "lab",
        status: { $in: ["active", "trialing"] },
      })
      .select({ stripeCustomerId: 1 })
      .lean<{ stripeCustomerId?: string }>();
    if (!subscription?.stripeCustomerId || !serverEnv.STRIPE_LAB_METER_EVENT_NAME) {
      return NextResponse.json({ error: "Lab usage billing is not configured" }, { status: 503 });
    }
    stripeCustomerId = subscription.stripeCustomerId;
  }

  let callbackUrl: string | undefined;
  if (parsed.data.callbackUrl) {
    try {
      await assertSafeCallbackUrl(parsed.data.callbackUrl);
      callbackUrl = parsed.data.callbackUrl;
    } catch {
      return NextResponse.json(
        { error: "callbackUrl must be a public HTTPS URL" },
        { status: 400 },
      );
    }
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.slice(0, 128) ?? null;
  const created = await createApiJob(authorization.apiKey, idempotencyKey, {
    documentUrl: parsed.data.documentUrl,
    sourceLab: parsed.data.sourceLab,
    sourceCountry: parsed.data.sourceCountry,
    reportDate: parsed.data.reportDate,
    callbackUrl,
  });

  if (created.created) {
    if (stripeCustomerId) {
      const eventSeed = idempotencyKey ?? created.jobId;
      const eventId = `lab_${createHash("sha256").update(eventSeed).digest("hex")}`;
      await recordLabUsage(stripeCustomerId, eventId).catch(() => {});
    }
    after(async () => {
      await processApiJob(created.jobId, { webhookSecret: created.webhookSecret });
    });
  }

  return NextResponse.json(created, { status: created.created ? 201 : 200 });
}
