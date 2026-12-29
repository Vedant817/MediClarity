// Async Lab API jobs (Goal 7/7): creation is idempotent per
// (apiKey, Idempotency-Key); processing reuses the shared structure
// pipeline; completion/failure is delivered to the caller's callbackUrl
// as an HMAC-SHA256-signed webhook (per-job secret, returned once).
import { createHash, createHmac, randomBytes } from "node:crypto";
import https from "node:https";
import connectDB from "./db.ts";
import ApiJob from "@/models/apiJob";
import { safeFetchDocument, resolvePublicAddress } from "./safe-fetch.ts";
import { validateReportFile } from "./upload-security.ts";
import {
  NoTextExtractedError,
  sandboxStructureResult,
  structureDocumentBytes,
} from "./lab-structure.ts";
import { labToFhirObservation } from "./fhir.ts";
import { logger } from "./logger.ts";
import { aiDisclaimer } from "./disclaimers.ts";
import { consumeAiBudget, refundAiBudget } from "./ai-budget.ts";
import { setLlmUsageContext } from "./llm-usage.ts";

export type CreateJobInput = {
  documentUrl: string;
  sourceLab?: string;
  sourceCountry?: string;
  reportDate?: string;
  callbackUrl?: string;
};

export async function assertSafeCallbackUrl(callbackUrl: string): Promise<{
  url: URL;
  pinned: { address: string; family: number };
}> {
  const url = new URL(callbackUrl);
  if (url.protocol !== "https:") {
    throw new Error("callbackUrl must use HTTPS");
  }
  if (url.username || url.password) {
    throw new Error("callbackUrl must not include credentials");
  }
  const pinned = await resolvePublicAddress(url.hostname);
  return { url, pinned };
}

function postPinnedWebhook(
  url: URL,
  pinned: { address: string; family: number },
  body: string,
  headers: Record<string, string>,
  timeoutMs = 10_000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const req = https.request(
      url,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": String(Buffer.byteLength(body, "utf8")),
        },
        // Pin socket to the validated public IP (zero DNS-rebinding TOCTOU).
        lookup: (_hostname, options, callback) => {
          const all = (options as { all?: boolean }).all;
          if (all) {
            callback(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            callback(null, pinned.address, pinned.family);
          }
        },
      },
      (res) => {
        res.resume();
        const code = res.statusCode ?? 0;
        resolve(code >= 200 && code < 300);
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("Webhook timeout"));
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.write(body);
    req.end();
  });
}

export function signJobWebhook(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export async function createApiJob(
  apiKey: { _id: unknown; userId: string; sandbox?: boolean },
  idempotencyKey: string | null,
  input: CreateJobInput,
): Promise<{ jobId: string; webhookSecret: string | null; created: boolean; status: string }> {
  await connectDB();
  if (idempotencyKey) {
    const existing = await ApiJob.findOne({ apiKeyId: apiKey._id, idempotencyKey }).lean();
    if (existing) {
      return {
        jobId: String(existing._id),
        webhookSecret: null,
        created: false,
        status: existing.status,
      };
    }
  }
  const webhookSecret = input.callbackUrl ? randomBytes(32).toString("hex") : null;
  const job = await ApiJob.create({
    apiKeyId: apiKey._id,
    userId: apiKey.userId,
    sandbox: Boolean(apiKey.sandbox),
    documentUrl: input.documentUrl,
    sourceLab: input.sourceLab,
    sourceCountry: input.sourceCountry,
    reportDate: input.reportDate,
    callbackUrl: input.callbackUrl,
    callbackSecretHash: webhookSecret
      ? createHash("sha256").update(webhookSecret).digest("hex")
      : undefined,
    idempotencyKey: idempotencyKey ?? undefined,
  }).catch(async (err: unknown) => {
    // Concurrent duplicate creation: return the winner's job.
    if ((err as { code?: number })?.code === 11000 && idempotencyKey) {
      const existing = await ApiJob.findOne({ apiKeyId: apiKey._id, idempotencyKey }).lean();
      if (existing) {
        return { _id: existing._id, status: existing.status, raced: true as const };
      }
    }
    throw err;
  });
  const raced = (job as { raced?: boolean }).raced === true;
  return {
    jobId: String(job._id),
    webhookSecret: raced ? null : webhookSecret,
    created: !raced,
    status: job.status,
  };
}

export type JobProcessingDeps = {
  fetchDocument?: typeof safeFetchDocument;
  structure?: typeof structureDocumentBytes;
  deliver?: (url: string, body: string, headers: Record<string, string>) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
};

async function deliverCallback(
  job: { callbackUrl?: string; callbackAttempts: number },
  secret: string | null,
  payload: Record<string, unknown>,
  deps: JobProcessingDeps,
): Promise<number> {
  if (!job.callbackUrl || !secret) return job.callbackAttempts;
  const body = JSON.stringify(payload);
  const deliver =
    deps.deliver ??
    (async (url: string, b: string, headers: Record<string, string>) => {
      const { url: parsedUrl, pinned } = await assertSafeCallbackUrl(url);
      return postPinnedWebhook(parsedUrl, pinned, b, headers, 10_000);
    });
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let attempts = job.callbackAttempts;
  for (const delay of [0, 1000, 3000]) {
    if (delay) await sleep(delay);
    attempts += 1;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = signJobWebhook(secret, timestamp, body);
    try {
      const ok = await deliver(job.callbackUrl, body, {
        "Content-Type": "application/json",
        "X-MediClarity-Signature": `sha256=${signature}`,
        "X-MediClarity-Timestamp": timestamp,
        "X-MediClarity-Event": String(payload.event ?? "job.completed"),
      });
      if (ok) break;
    } catch {
      // retry loop continues; final failure is recorded on the job
    }
  }
  return attempts;
}

/**
 * Process one queued job. The webhook secret is kept only in memory for
 * the delivery that immediately follows completion (the stored hash is
 * for verification tooling/retry by operators with the returned secret).
 */
export async function processApiJob(
  jobId: string,
  opts: { webhookSecret?: string | null; deps?: JobProcessingDeps } = {},
): Promise<void> {
  await connectDB();
  const job = await ApiJob.findById(jobId);
  if (!job || job.status !== "queued") return;
  // Erasure/revocation guard (Final Tech HIGH-1): a job queued before the
  // account was erased (or its key revoked) must never process or deliver.
  const { isUserErased } = await import("./account-deletion.ts");
  const { default: ApiKeyModel } = await import("@/models/apiKey");
  const erased = await isUserErased(job.userId).catch(() => true);
  const keyAlive = await ApiKeyModel.exists({ _id: job.apiKeyId, revokedAt: null }).catch(
    () => false,
  );
  if (erased || !keyAlive) {
    job.status = "failed";
    job.errorCode = erased ? "USER_ERASED" : "API_KEY_REVOKED";
    job.errorMessage = "Job owner or API key no longer exists; not processed.";
    job.completedAt = new Date();
    await job.save();
    return;
  }
  job.status = "processing";
  await job.save();

  const deps = opts.deps ?? {};
  const fetchDocument = deps.fetchDocument ?? safeFetchDocument;
  const structure = deps.structure ?? structureDocumentBytes;

  try {
    let result: Record<string, unknown>;
    if (job.sandbox) {
      const demo = sandboxStructureResult();
      result = {
        labs: demo.labs,
        fhir: demo.labs.map(labToFhirObservation),
        summary: demo.summary,
        disclaimer: aiDisclaimer("api"),
        synthetic: true,
      };
    } else {
      const document = await fetchDocument(job.documentUrl);
      const bytes = await validateReportFile(
        new File([document.bytes], "document", { type: document.contentType }),
      );
      await consumeAiBudget(job.userId, 2);
      setLlmUsageContext({ userId: job.userId, jobId: String(job._id) });
      let structured: Awaited<ReturnType<typeof structure>>;
      try {
        structured = await structure(bytes, document.contentType, {
          sourceLab: job.sourceLab,
          sourceCountry: job.sourceCountry,
          reportDate: job.reportDate,
        });
      } catch (err) {
        await refundAiBudget(job.userId, 2);
        throw err;
      }
      result = {
        labs: structured.labs,
        fhir: structured.labs.map(labToFhirObservation),
        summary: structured.summary,
        disclaimer: aiDisclaimer("api"),
        provenance: {
          normalizedAt: new Date().toISOString(),
          normalizationVersion: structured.labs[0]?.normalization.version ?? "2026-10-15",
          warning: "Candidate name and LOINC mappings require validation before clinical use.",
        },
      };
    }
    // Pre-delivery re-check (Tech delta minor): erasure/key revocation
    // that lands mid-flight must not receive PHI via webhook.
    const erasedNow = await isUserErased(job.userId).catch(() => true);
    const keyAliveNow = await ApiKeyModel.exists({
      _id: job.apiKeyId,
      revokedAt: null,
    }).catch(() => false);
    if (erasedNow || !keyAliveNow) {
      job.status = "failed";
      job.errorCode = erasedNow ? "USER_ERASED" : "API_KEY_REVOKED";
      job.errorMessage = "Job owner or API key no longer exists; not processed.";
      job.result = undefined;
      job.completedAt = new Date();
      await job.save();
      return;
    }
    job.result = result;
    job.status = "completed";
    job.completedAt = new Date();
    await job.save();
    job.callbackAttempts = await deliverCallback(
      job,
      opts.webhookSecret ?? null,
      { event: "job.completed", jobId: String(job._id), result },
      deps,
    );
    await job.save();
  } catch (err) {
    const code =
      err instanceof NoTextExtractedError
        ? "NO_TEXT_EXTRACTED"
        : ((err as { code?: string })?.code ?? "PROCESSING_FAILED");
    job.status = "failed";
    job.errorCode = typeof code === "string" ? code : "PROCESSING_FAILED";
    job.errorMessage =
      err instanceof NoTextExtractedError
        ? "No text could be extracted from the document."
        : "Document processing failed.";
    job.completedAt = new Date();
    await job.save();
    logger.warn({ errName: err instanceof Error ? err.name : "unknown", jobId }, "api job failed");
    job.callbackAttempts = await deliverCallback(
      job,
      opts.webhookSecret ?? null,
      {
        event: "job.failed",
        jobId: String(job._id),
        error: { code: job.errorCode, message: job.errorMessage },
      },
      deps,
    );
    await job.save();
  }
}
