import { createHash } from "node:crypto";
import { after, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateApiKey, consumeApiKeyQuota } from "@/lib/api-keys";
import { consentWithdrawn } from "@/lib/consent";
import { isAiTaskKilled } from "@/lib/llm";
import { assertSafeCallbackUrl, createApiJob, processApiJob } from "@/lib/lab-jobs";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { recordLabUsage } from "@/lib/stripe";
import { logger } from "@/lib/logger";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { serverEnv } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
  const authorization = await authenticateApiKey(request.headers.get("x-api-key"), "/api/v1/jobs");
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
    if (isAiTaskKilled("extract")) {
      return NextResponse.json(
        { error: "Document processing is temporarily unavailable", code: "AI_PROVIDER_KILLED" },
        { status: 503 },
      );
    }
    const withdrawn = await consentWithdrawn(authorization.apiKey.userId, "ai_processing").catch(
      () => true,
    );
    if (withdrawn) {
      return NextResponse.json(
        {
          error: "AI processing consent withdrawn for this API key's owner",
          code: "AI_CONSENT_WITHDRAWN",
        },
        { status: 403 },
      );
    }
  }

  // Validate documentUrl upfront before metering or queuing.
  try {
    await assertSafeCallbackUrl(parsed.data.documentUrl);
  } catch {
    return NextResponse.json(
      { error: "documentUrl must resolve to a public HTTPS URL" },
      { status: 400 },
    );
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

  const rawIdempotencyKey = request.headers.get("idempotency-key")?.trim().slice(0, 128);
  const idempotencyKey = rawIdempotencyKey ? rawIdempotencyKey : null;
  if (idempotencyKey) {
    const existingJob = await tenantRepos(authorization.apiKey.userId)
      .apiJobs.findOne({ apiKeyId: authorization.apiKey._id, idempotencyKey })
      .select({ _id: 1, status: 1 })
      .lean<{ _id: unknown; status: string }>();
    if (existingJob) {
      return NextResponse.json(
        {
          jobId: String(existingJob._id),
          webhookSecret: null,
          created: false,
          status: existingJob.status,
        },
        { status: 200 },
      );
    }
  }

  const quota = await consumeApiKeyQuota(authorization.apiKey._id);
  if (!quota.ok) {
    return NextResponse.json({ error: quota.error }, { status: quota.status });
  }

  const refundQuota = async () => {
    if (authorization.sandbox) return;
    await tenantRepos(authorization.apiKey.userId)
      .apiKeys.updateOne(
        {
          _id: authorization.apiKey._id,
          usageMonth: quota.usageMonth,
          monthlyUsage: { $gte: 1 },
        },
        { $inc: { monthlyUsage: -1 } },
      )
      .catch((err) => {
        logger.warn(
          { errName: err instanceof Error ? err.name : "unknown" },
          "Lab job API key quota refund failed",
        );
      });
  };

  let created: Awaited<ReturnType<typeof createApiJob>>;
  try {
    created = await createApiJob(authorization.apiKey, idempotencyKey, {
      documentUrl: parsed.data.documentUrl,
      sourceLab: parsed.data.sourceLab,
      sourceCountry: parsed.data.sourceCountry,
      reportDate: parsed.data.reportDate,
      callbackUrl,
    });
  } catch (err) {
    await refundQuota();
    throw err;
  }

  if (created.created) {
    if (stripeCustomerId) {
      const eventSeed = idempotencyKey
        ? `${authorization.apiKey._id}:${idempotencyKey}`
        : created.jobId;
      const eventId = `lab_${createHash("sha256").update(eventSeed).digest("hex")}`;
      await recordLabUsage(stripeCustomerId, eventId).catch((err) => {
        logger.error(
          { errName: err instanceof Error ? err.name : "unknown", jobId: created.jobId },
          "Lab job Stripe usage metering failed",
        );
      });
    }
    after(async () => {
      await processApiJob(created.jobId, { webhookSecret: created.webhookSecret });
    });
  } else {
    await refundQuota();
  }

  return NextResponse.json(created, { status: created.created ? 201 : 200 });
}
