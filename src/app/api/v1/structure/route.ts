import { aiDisclaimer } from "@/lib/disclaimers";
import { logger } from "@/lib/logger";
import { serverEnv } from "../../../../lib/env.ts";
import { z } from "zod";
import { authenticateApiKey, consumeApiKeyQuota } from "@/lib/api-keys";
import { labToFhirObservation } from "@/lib/fhir";
import {
  NoTextExtractedError,
  sandboxStructureResult,
  structureDocumentBytes,
} from "@/lib/lab-structure";
import {
  AiBudgetExceededError,
  AiConsentWithdrawnError,
  consumeAiBudget,
  refundAiBudget,
} from "@/lib/ai-budget";
import { safeFetchDocument } from "@/lib/safe-fetch";
import { validateReportFile } from "@/lib/upload-security";
import connectDB from "@/lib/db";
import { recordLabUsage } from "@/lib/stripe";
import { tenantRepos } from "@/server/repositories";
import { createHash } from "node:crypto";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

const requestSchema = z.object({
  documentUrl: z.string().url().max(2_000),
  sourceLab: z.string().trim().max(160).optional(),
  sourceCountry: z.string().trim().max(80).optional(),
  reportDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "reportDate must use YYYY-MM-DD")
    .refine((value) => {
      const date = new Date(`${value}T00:00:00.000Z`);
      return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
    }, "reportDate must be a real calendar date")
    .optional(),
});

export const maxDuration = 60;

export async function POST(request: Request) {
  if (!isFeatureEnabled("labApi")) return featureDisabledResponse("labApi");
  const authorization = await authenticateApiKey(
    request.headers.get("x-api-key"),
    "/api/v1/structure",
  );
  if (!authorization.ok)
    return Response.json({ error: authorization.error }, { status: authorization.status });

  await connectDB();
  if (authorization.sandbox) {
    const parsedSandbox = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsedSandbox.success)
      return Response.json({ error: "A valid public documentUrl is required" }, { status: 400 });
    const quota = await consumeApiKeyQuota(authorization.apiKey._id);
    if (!quota.ok) return Response.json({ error: quota.error }, { status: quota.status });
    const demo = sandboxStructureResult();
    return Response.json({
      labs: demo.labs,
      fhir: demo.labs.map(labToFhirObservation),
      summary: demo.summary,
      disclaimer: aiDisclaimer("api"),
      provenance: {
        normalizedAt: new Date().toISOString(),
        normalizationVersion: demo.labs[0]?.normalization.version ?? "2026-10-15",
        warning: "Candidate name and LOINC mappings require validation before clinical use.",
      },
      synthetic: true,
    });
  }
  const subscription = await tenantRepos(authorization.apiKey.userId)
    .subscriptions.findOne({
      plan: "lab",
      status: { $in: ["active", "trialing"] },
    })
    .select({ stripeCustomerId: 1 })
    .lean<{ stripeCustomerId?: string }>();
  if (!subscription?.stripeCustomerId || !serverEnv.STRIPE_LAB_METER_EVENT_NAME) {
    return Response.json({ error: "Lab usage billing is not configured" }, { status: 503 });
  }

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return Response.json({ error: "A valid public documentUrl is required" }, { status: 400 });

  // Fetch & validate bytes before consuming monthly API quota or AI budget.
  let document: { contentType: string; bytes: Uint8Array };
  try {
    document = await safeFetchDocument(parsed.data.documentUrl);
  } catch (error) {
    logger.warn({ err: error }, "Lab Structure API rejected document URL");
    return Response.json(
      { error: "documentUrl must resolve to a public HTTPS resource" },
      { status: 400 },
    );
  }

  let bytes: Uint8Array;
  try {
    bytes = await validateReportFile(
      new File([document.bytes], "document", { type: document.contentType }),
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Invalid document" },
      { status: 400 },
    );
  }

  // Per-user AI budget (Goal 6/7): extract + summary below = 2 units,
  // consumed before any provider call (fail-closed).
  let budget: { month: string };
  try {
    budget = await consumeAiBudget(authorization.apiKey.userId, 2);
  } catch (error) {
    if (error instanceof AiBudgetExceededError) {
      return Response.json(
        { error: "Monthly AI limit reached for this API key's owner", code: error.code },
        { status: 429 },
      );
    }
    if (error instanceof AiConsentWithdrawnError) {
      return Response.json(
        { error: "AI processing consent withdrawn for this API key's owner", code: error.code },
        { status: 403 },
      );
    }
    throw error;
  }

  const quota = await consumeApiKeyQuota(authorization.apiKey._id);
  if (!quota.ok) {
    await refundAiBudget(authorization.apiKey.userId, 2, budget.month);
    return Response.json({ error: quota.error }, { status: quota.status });
  }

  let structuredDone = false;
  try {
    const { labs, summary } = await structureDocumentBytes(
      bytes,
      document.contentType,
      parsed.data,
    );
    structuredDone = true;

    const idempotencyKey = request.headers.get("idempotency-key")?.slice(0, 128);
    const eventSeed = idempotencyKey
      ? `${authorization.apiKey._id}:${idempotencyKey}`
      : `${authorization.apiKey._id}:${quota.usageMonth}:${quota.monthlyUsage}`;
    const reportEventId = `lab_${createHash("sha256").update(eventSeed).digest("hex")}`;
    await recordLabUsage(subscription.stripeCustomerId, reportEventId);

    return Response.json({
      labs,
      fhir: labs.map(labToFhirObservation),
      summary,
      disclaimer: aiDisclaimer("api"),
      provenance: {
        normalizedAt: new Date().toISOString(),
        normalizationVersion: labs[0]?.normalization.version ?? "2026-10-15",
        warning: "Candidate name and LOINC mappings require validation before clinical use.",
      },
      usageEventId: reportEventId,
    });
  } catch (error) {
    if (!structuredDone) {
      await refundAiBudget(authorization.apiKey.userId, 2, budget.month);
    }
    if (error instanceof NoTextExtractedError) {
      return Response.json({ error: error.message }, { status: 422 });
    }
    logger.error({ err: error }, "Lab Structure API failed");
    return Response.json({ error: "Document processing failed" }, { status: 422 });
  }
}
