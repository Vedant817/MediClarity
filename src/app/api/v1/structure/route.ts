import { logger } from "@/lib/logger";
import { serverEnv } from "../../../../lib/env.ts";
import { z } from "zod";
import { authenticateAndMeterApiKey } from "@/lib/api-keys";
import { aiDisclaimer, ensureDisclaimer } from "@/lib/disclaimers";
import { labToFhirObservation } from "@/lib/fhir";
import { extractStructuredLabs, llmMessageText } from "@/lib/lab-extraction";
import { getLLM } from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";
import { normalizeLabs } from "@/lib/labs";
import { runOcrFromBytes } from "@/lib/ocr";
import { safeFetchDocument } from "@/lib/safe-fetch";
import { validateReportFile } from "@/lib/upload-security";
import connectDB from "@/lib/db";
import { recordLabUsage } from "@/lib/stripe";
import Subscription from "@/models/subscription";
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

type OcrPage = { markdown?: string; text?: string };

export async function POST(request: Request) {
  if (!isFeatureEnabled("labApi")) return featureDisabledResponse("labApi");
  const authorization = await authenticateAndMeterApiKey(
    request.headers.get("x-api-key"),
    "/api/v1/structure",
  );
  if (!authorization.ok)
    return Response.json({ error: authorization.error }, { status: authorization.status });

  await connectDB();
  const subscription = await Subscription.findOne({
    userId: authorization.apiKey.userId,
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

  // Per-user AI budget (Goal 6/7): extract + summary below = 2 units,
  // consumed before any provider call (fail-closed).
  try {
    await consumeAiBudget(authorization.apiKey.userId, 2);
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

  // P6 T2.10: the server fetches the untrusted URL itself (pinned DNS,
  // bounded body), validates the bytes, and hands only the bytes to OCR.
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

  try {
    const ocr =
      document.contentType === "application/pdf"
        ? await runOcrFromBytes(bytes, "pdf", "report.pdf")
        : await runOcrFromBytes(bytes, "image", "report-image");
    const text = ((ocr.pages ?? []) as OcrPage[])
      .map((page) => page.markdown || page.text || "")
      .join("\n\n")
      .trim();
    if (!text)
      return Response.json(
        { error: "No text could be extracted from the document" },
        { status: 422 },
      );

    const extracted = await extractStructuredLabs(text, parsed.data);
    const labs = normalizeLabs(
      extracted,
      parsed.data.reportDate ? new Date(parsed.data.reportDate) : new Date(),
    );
    const summaryMessage = await getLLM("summary").invoke(
      `Summarize the following lab report in plain language. Use only facts in the text, never diagnose, and end with "${aiDisclaimer("api")}"\n\n${text.slice(0, 120_000)}`,
    );

    const idempotencyKey = request.headers.get("idempotency-key")?.slice(0, 128);
    const eventSeed =
      idempotencyKey ||
      `${authorization.apiKey._id}:${authorization.apiKey.usageMonth}:${authorization.apiKey.monthlyUsage}`;
    const reportEventId = `lab_${createHash("sha256").update(eventSeed).digest("hex")}`;
    await recordLabUsage(subscription.stripeCustomerId, reportEventId);

    return Response.json({
      labs,
      fhir: labs.map(labToFhirObservation),
      summary: ensureDisclaimer(llmMessageText(summaryMessage).trim(), "api"),
      provenance: {
        normalizedAt: new Date().toISOString(),
        normalizationVersion: labs[0]?.normalization.version ?? "2026-10-15",
        warning: "Candidate name and LOINC mappings require validation before clinical use.",
      },
      usageEventId: reportEventId,
    });
  } catch (error) {
    logger.error({ err: error }, "Lab Structure API failed");
    return Response.json({ error: "Document processing failed" }, { status: 422 });
  }
}
