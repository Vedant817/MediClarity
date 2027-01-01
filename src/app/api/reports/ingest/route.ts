import { createHash } from "node:crypto";
import { after } from "next/server";
import { logger } from "@/lib/logger";
import { auth, currentUser } from "@clerk/nextjs/server";
import { z } from "zod";
import { storage as uploader } from "@/lib/storage";
import connectDB from "@/lib/db";
import { Types } from "mongoose";
import { setLlmUsageContext } from "@/lib/llm-usage";
import { extractStructuredLabsTyped } from "@/lib/lab-extraction";
import { findPossibleDuplicate, type DuplicateRow } from "@/lib/duplicate-detection";
import { normalizeLabs } from "@/lib/labs";
import { modalExtractedReportDate } from "@/lib/report-date";
import { subtractMonths } from "@/lib/retention";
import { resolveSubject, SubjectAccessError } from "@/lib/subject";
import {
  ocrSettings,
  OcrUnavailableError,
  OcrUnreadableDocumentError,
  runOcrFromBytes,
} from "@/lib/ocr";
import { extractionSettings } from "@/lib/llm";
import { extractionPromptVersion } from "@/lib/prompts/extract.v1";
import { NORMALIZATION_VERSION } from "@/lib/labs";
import { extractPdfTextLayer, findSourceSpan } from "@/lib/pdf-text-layer";
import { extractReportEnrichment } from "@/lib/report-enrichment";
import {
  releaseReportQuota,
  renewReportQuota,
  commitReportQuota,
  reserveReportQuota,
  type ReportQuotaReservation,
} from "@/lib/report-quota";
import { settleSummary, summarizeReport } from "@/lib/report-summary";
import { shouldRunEnrichment } from "@/lib/features";
import { durationBucket, errorClassOf, track } from "@/lib/analytics";
import { appendAuditEvent } from "@/lib/audit-log";
import { withSpan } from "@/lib/telemetry";
import { guardSummary } from "@/lib/summary-guard";
import { toPlainExcerpt } from "@/lib/summary-excerpt";
import {
  HeicDecodeUnavailableError,
  MAX_UPLOAD_BODY_BYTES,
  stripImageMetadata,
  validateReportFile,
} from "@/lib/upload-security";
import {
  detectUnitConflicts,
  extractPrintedPatientName,
  patientNameMismatch,
  sensitivityFlagsFromText,
} from "@/lib/report-signals";
import { assembleUploadSession, discardS3SessionChunks } from "@/lib/upload-session";
import { AiProviderKilledError, isAiTaskKilled } from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";
import { rateLimit } from "@/lib/rate-limit";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  });

const metadataSchema = z.object({
  sourceLab: z.string().trim().max(160).optional(),
  sourceCountry: z.string().trim().max(80).optional(),
  reportDate: isoDateSchema.optional(),
  // F01: subject profile this report belongs to (validated server-side
  // against the caller's own profiles; never trusted as-is).
  profileId: z.string().trim().max(64).optional(),
});

type CloudinaryUpload = {
  secure_url: string;
  public_id: string;
  resource_type: string;
  storedBytes: Uint8Array;
  storedMime: string;
};

type OcrPage = { markdown?: string; text?: string };

function optionalFormString(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

/** Local EXIF strip + mime relabel (no network). Split from the upload PUT
 *  so OCR on the prepared bytes can overlap the storage round-trip
 *  (latency tranche 3; prepared bytes are exactly what OCR always saw). */
async function prepareStoredBytes(
  file: File,
  bytes: Uint8Array,
): Promise<{ storedBytes: Uint8Array; storedMime: string }> {
  // Strip EXIF/GPS metadata from images before storage (Suite 8):
  // stored originals are reachable via share links and packets.
  const storedBytes = file.type.startsWith("image/")
    ? await stripImageMetadata(bytes, file.type)
    : bytes;
  // HEIC/HEIF are transcoded to JPEG by the strip re-encode: relabel so
  // downstream OCR/consumers see the actual stored format.
  const storedMime =
    file.type === "image/heic" || file.type === "image/heif" ? "image/jpeg" : file.type;
  return { storedBytes, storedMime };
}

async function putPreparedUpload(prepared: {
  storedBytes: Uint8Array;
  storedMime: string;
}): Promise<CloudinaryUpload> {
  const dataUri = `data:${prepared.storedMime};base64,${Buffer.from(prepared.storedBytes).toString("base64")}`;
  const result = await uploader.upload(dataUri, {
    invalidate: true,
    resource_type: "auto",
    folder: "med_insight",
    type: "authenticated",
    use_filename: false,
    unique_filename: true,
  });
  return {
    secure_url: result.secure_url,
    public_id: result.public_id,
    resource_type: result.resource_type,
    storedBytes: prepared.storedBytes,
    storedMime: prepared.storedMime,
  };
}

async function destroyUpload(upload: CloudinaryUpload | null): Promise<void> {
  if (!upload) return;
  await uploader.destroy(upload.public_id, {
    invalidate: true,
    resource_type: upload.resource_type as "image" | "raw" | "video",
  });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const limit = rateLimit(`ingest:${userId}`, { capacity: 20, refillPerMinute: 20 });
  if (!limit.ok) {
    return Response.json(
      {
        error: "Too many uploads in a short time. Please wait a moment and try again.",
        code: "RATE_LIMITED",
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  // P5 T5.6: process-level analytics only; the person id is hashed inside
  // track() and no clinical content is ever a property.
  const startedAt = performance.now();
  const receivedAt = new Date();

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BODY_BYTES) {
    return Response.json({ error: "Report upload is limited to 15 MB" }, { status: 413 });
  }

  // Resumable-upload branch (Goal 5/7): a completed chunk session
  // assembles into the same File the multipart path would carry.
  let file: File | null = null;
  let sessionId: string | null = null;
  // Assembled session record, retained so terminal cleanup below can
  // route staged-byte deletion by the session's stored backend (S3
  // chunk objects vs Mongo UploadChunk docs) without a re-read.
  let chunkSession: { _id?: unknown; storageBackend?: string | null; chunkCount?: number } | null =
    null;
  let metadataSource: Record<string, unknown> = {};
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof body?.uploadSessionId !== "string" || !body.uploadSessionId) {
      return Response.json({ error: "uploadSessionId is required" }, { status: 400 });
    }
    sessionId = body.uploadSessionId;
    metadataSource = body;
    await connectDB();
    const assembled = await assembleUploadSession(sessionId, userId);
    if (!assembled || assembled.session.completedHash !== assembled.fileHash) {
      return Response.json(
        {
          error:
            "This upload session is incomplete or expired. Please select the file again to resume the upload.",
          code: "UPLOAD_SESSION_INCOMPLETE",
        },
        { status: 409 },
      );
    }
    chunkSession = assembled.session;
    file = new File([assembled.bytes], assembled.session.filename, {
      type: assembled.session.mimeType,
    });
  } else {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return Response.json({ error: "A multipart report upload is required" }, { status: 400 });
    }
    const formFile = formData.get("file");
    if (formFile instanceof File) file = formFile;
    metadataSource = {
      sourceLab: optionalFormString(formData, "sourceLab"),
      sourceCountry: optionalFormString(formData, "sourceCountry"),
      reportDate: optionalFormString(formData, "reportDate"),
      profileId: optionalFormString(formData, "profileId"),
    };
  }
  if (!(file instanceof File)) {
    return Response.json({ error: "No report file was provided" }, { status: 400 });
  }
  // Terminal-outcome session cleanup (F-SU-30 + Tech delta M1): the
  // metadata/validation/password returns below happen BEFORE the main
  // try/finally, so they must clean up explicitly or a resumable
  // session's bytes orphan until TTL on those paths too.
  const cleanupSession = async () => {
    if (!sessionId) return;
    await Promise.allSettled([
      tenantRepos(userId).uploadChunks.deleteMany({ sessionId, userId }),
      tenantRepos(userId).uploadSessions.deleteOne({ _id: sessionId, userId }),
      discardS3SessionChunks(chunkSession),
    ]);
  };
  const cleanMeta = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : typeof v === "string" ? undefined : undefined;
  const metadata = metadataSchema.safeParse({
    sourceLab: cleanMeta(metadataSource.sourceLab),
    sourceCountry: cleanMeta(metadataSource.sourceCountry),
    reportDate: cleanMeta(metadataSource.reportDate),
    profileId: cleanMeta(metadataSource.profileId),
  });
  if (!metadata.success) {
    await cleanupSession();
    return Response.json(
      { error: "Invalid report metadata", details: metadata.error.flatten() },
      { status: 400 },
    );
  }

  // F01 subject resolution (server-side, deny-by-default): a foreign
  // or unknown profile id is an opaque 404 before any processing.
  let subjectProfileId: string | null = null;
  try {
    await connectDB();
    const subject = await resolveSubject(userId, metadata.data.profileId ?? null, {
      forWrite: true,
    });
    subjectProfileId = subject.vaultEnabled ? subject.subjectProfileId : null;
  } catch (error) {
    await cleanupSession();
    if (error instanceof SubjectAccessError) {
      return Response.json(
        { error: "Profile not found", code: "SUBJECT_NOT_FOUND" },
        { status: 404 },
      );
    }
    throw error;
  }

  let bytes: Uint8Array;
  try {
    bytes = await validateReportFile(file);
  } catch (error) {
    await cleanupSession();
    return Response.json(
      { error: error instanceof Error ? error.message : "Invalid report file" },
      { status: 400 },
    );
  }

  // Password-protected PDFs: fail fast with a remedy before quota or
  // storage (OCR cannot open them either).
  const preLayer = file.type === "application/pdf" ? await extractPdfTextLayer(bytes) : null;
  if (preLayer?.passwordProtected) {
    await cleanupSession();
    return Response.json(
      {
        error:
          "This PDF is password-protected. Remove the password (save an unlocked copy) and upload again.",
        code: "PASSWORD_PROTECTED",
      },
      { status: 422 },
    );
  }

  // Duplicate detection (Goal 5/7): same bytes already in this account
  // returns the existing report instead of re-storing/re-processing.
  const fileHash = createHash("sha256").update(bytes).digest("hex");
  await connectDB();
  const existingReport = await tenantRepos(userId)
    .reports.findOne({ userId, fileHash })
    .select("_id")
    .lean();
  if (existingReport) {
    await cleanupSession();
    return Response.json({
      duplicate: true,
      // Both keys: success shape uses report.id, duplicate historically
      // reportId - keep them identical so clients need one contract (QA1).
      id: String(existingReport._id),
      reportId: String(existingReport._id),
      message: "This report is already in your account.",
    });
  }

  let reservation: ReportQuotaReservation | null = null;
  let upload: CloudinaryUpload | null = null;
  let uploadPromise: Promise<CloudinaryUpload> | null = null;
  let reportId: string | null = null;
  let committed = false;

  try {
    const ingestReportId = new Types.ObjectId();
    reservation = await reserveReportQuota(userId, ingestReportId);
    if (!reservation) {
      return Response.json(
        {
          error: "Monthly report limit reached",
          code: "REPORT_LIMIT_REACHED",
          upgradeUrl: "/pricing",
        },
        { status: 402 },
      );
    }

    // Per-user AI budget + consent gate (Goal 6/7): consumed BEFORE any
    // vendor processing (OCR/extraction/summary) and AFTER quota reservation
    // so over-quota users never burn AI budget (finally releases quota on error).
    // Only `extract` halts ingestion; if only `summary` is killed, settleSummary
    // degrades cleanly to the flagged deterministic summary.
    if (isAiTaskKilled("extract")) throw new AiProviderKilledError("extract");
    await consumeAiBudget(userId, 2);

    // Start the Clerk profile fetch now so it overlaps storage upload,
    // OCR and extraction instead of serializing right before persist
    // (latency tranche 2; the name is only read far below). Failures are
    // logged at creation so an unawaited early-return path (NOT_A_LAB_REPORT)
    // never swallows them silently.
    const profileUserPromise = currentUser().catch((err) => {
      logger.warn({ err }, "profile fetch failed; patient-name check skipped");
      return null;
    });

    // Storage PUT overlaps OCR (latency tranche 3): both consume the
    // locally prepared (EXIF-stripped) bytes, so neither waits for the
    // other. The PUT is joined before any exit path that needs the
    // uploaded object; the attached catch keeps a pre-join rejection
    // handled (the await below still surfaces it).
    const prepared = await prepareStoredBytes(file, bytes);
    uploadPromise = putPreparedUpload(prepared);
    void uploadPromise.catch(() => undefined);

    // A born-digital PDF already carries its text: read it in-house and skip
    // the vision OCR vendor. Scans and photos pass EXIF-stripped bytes directly
    // to Mistral's files endpoint so private/authenticated storage URLs never
    // need to be fetched externally by the OCR vendor.
    const textLayer = preLayer;
    let fullText: string;
    if (textLayer?.usable) {
      fullText = textLayer.text;
    } else {
      const ocrKind = prepared.storedMime === "application/pdf" ? "pdf" : "image";
      const ocrExt =
        prepared.storedMime === "application/pdf"
          ? "pdf"
          : prepared.storedMime === "image/png"
            ? "png"
            : prepared.storedMime === "image/webp"
              ? "webp"
              : "jpg";
      const ocr = await runOcrFromBytes(prepared.storedBytes, ocrKind, `report.${ocrExt}`);
      fullText = ((ocr.pages ?? []) as OcrPage[])
        .map((page) => page.markdown || page.text || "")
        .join("\n\n")
        .trim();
    }
    const textReadyAt = new Date();
    if (!fullText) {
      return Response.json(
        { error: "No text could be extracted from the report" },
        { status: 422 },
      );
    }

    const analysisText = fullText.slice(0, 200_000);
    // Pre-mint the report id so every LLM call below (extract/summary)
    // ledgers against it for cost-per-report (T5.8, ADR-0030 addendum).
    setLlmUsageContext({ userId, reportId: String(ingestReportId) });
    // (Budget already consumed pre-OCR below; see gate after dedupe.)
    // Start the summary round-trip BEFORE extraction so it overlaps
    // instead of serializing after it on the default inference path
    // (QA2 F2). The no-op catch marks it handled until settled below.
    const summaryPromise = summarizeReport(analysisText);
    summaryPromise.catch(() => {});
    const pipeline = {
      ...ocrSettings(Boolean(textLayer?.usable)),
      ...extractionSettings(),
      promptVersion: extractionPromptVersion,
      normVersion: NORMALIZATION_VERSION,
    };
    const [typedExtraction] = await withSpan("ingest.extract", { "pipeline.step": "extract" }, () =>
      Promise.all([extractStructuredLabsTyped(analysisText, metadata.data)]),
    );
    const extractedLabs = typedExtraction.labs;
    const extractedAt = new Date();
    // Enrichment (medications + education LLM extraction) runs AFTER the
    // response via after() below: it must never stall the wedge upload,
    // and FEATURE_MEDICATIONS=false removes the call entirely (the flag
    // gates the call, not just the inserts - SysCrit [2/7] MAJOR-3).

    await connectDB();
    // Form date wins; otherwise derive from the document's own extracted
    // lab dates (modal day) so chat/reminders/reports cite the printed
    // report date, not the upload date (wave-1 strong QA W15).
    const modalDay = modalExtractedReportDate(extractedLabs);
    const reportDate = metadata.data.reportDate
      ? new Date(`${metadata.data.reportDate}T00:00:00.000Z`)
      : modalDay
        ? new Date(`${modalDay}T00:00:00.000Z`)
        : undefined;
    const normalizedLabs = await withSpan(
      "ingest.normalize",
      { "pipeline.step": "normalize", "labs.count": extractedLabs.length },
      () => normalizeLabs(extractedLabs, reportDate ?? new Date()),
    );
    // Non-lab documents (prescriptions, bills, discharge summaries):
    // say so plainly instead of storing an empty report. Cleanup is
    // the finally block's job (committed=false: destroy upload +
    // release quota exactly once) - do not duplicate it here.
    if (normalizedLabs.length === 0) {
      // U06: a provider/malformed failure is retryable, unlike a
      // genuinely lab-free document — say which one happened.
      if (typedExtraction.outcome === "malformed" || typedExtraction.outcome === "unparseable") {
        return Response.json(
          {
            error:
              "We couldn't read the lab results this time. Please try again in a moment, or upload a clearer copy.",
            code: "EXTRACTION_FAILED",
          },
          { status: 422 },
        );
      }
      return Response.json(
        {
          error:
            "We couldn't find lab results in this document. If this is a lab report, try a clearer photo or a PDF copy. Prescriptions, bills and discharge summaries aren't supported yet.",
          code: "NOT_A_LAB_REPORT",
        },
        { status: 422 },
      );
    }
    // Gap F: a provider failure degrades to the deterministic template with
    // a persisted, user-visible flag - it must never silently look like a
    // successful model summary, and must not block the whole ingest.
    const summarized = await withSpan("ingest.summarize", { "pipeline.step": "summarize" }, () =>
      settleSummary(summaryPromise, normalizedLabs),
    );
    const summarizedAt = new Date();
    // T4.10: check the summary against the structured rows before it is stored.
    // There is no second model call here (the summary already cost one), so an
    // unfaithful text is replaced by the deterministic template. A degraded
    // template is faithful by construction and skips the guard.
    const guarded = summarized.degraded
      ? { summary: summarized.summary, attempts: 0, fellBack: true, issues: [] }
      : await withSpan("ingest.summary_guard", { "pipeline.step": "summary_guard" }, () =>
          guardSummary({ summary: summarized.summary, labs: normalizedLabs }),
        );
    if (guarded.fellBack) {
      logger.warn(
        { issueKinds: guarded.issues.map((issue) => issue.kind) },
        "Summary guard replaced an unfaithful summary",
      );
    }
    // Join the storage PUT started near the top of processing (latency
    // tranche 3): until here it overlapped OCR/extraction/summary. Every
    // earlier exit either happens before the PUT starts or flows through
    // the finally cleanup, which settles the in-flight PUT and destroys
    // the object, so no orphan can leak from overlapping.
    upload = await uploadPromise;
    // Always prefer the owner proxy (/api/reports/[id]/file) when storageId is set
    // so neither public Cloudinary URLs nor expiring S3 presigned URLs are persisted.
    const persistedFileUrl = upload.public_id ? undefined : upload.secure_url;
    // Trust signals (Goal 5/7): wrong-person warning + sensitivity flags.
    const printedName = extractPrintedPatientName(fullText);
    const profileUser = await profileUserPromise;
    const profileName =
      [profileUser?.firstName, profileUser?.lastName].filter(Boolean).join(" ") || null;
    const mismatch = patientNameMismatch(printedName, profileName);
    const sensitivityFlags = sensitivityFlagsFromText(
      fullText,
      extractedLabs.map((l) => l.patientAge),
    );
    await renewReportQuota(reservation);
    // D02: warn at upload time when this report's own date is already
    // past the user's retention cutoff (the daily sweep will delete it).
    let retentionWarning: string | null = null;
    try {
      const pref = await tenantRepos(userId)
        .preferences.findOne({ userId })
        .select("reportRetentionMonths")
        .lean();
      const months = pref?.reportRetentionMonths;
      if (months && reportDate && reportDate < subtractMonths(new Date(), months)) {
        retentionWarning =
          "This report's date is older than your retention period, so the daily sweep will delete it. Download anything you need first.";
      }
    } catch {
      /* Warning is advisory only; ingest never fails on it. */
    }
    const report = await withSpan(
      "ingest.persist",
      { "pipeline.step": "persist", "labs.count": normalizedLabs.length },
      () =>
        tenantRepos(userId).reports.create({
          _id: ingestReportId,
          pipeline,
          userId,
          profileId: subjectProfileId,
          fileUrl: persistedFileUrl,
          storageId: upload?.public_id,
          storageResourceType: upload?.resource_type,
          summary: guarded.summary,
          summaryExcerpt: toPlainExcerpt(guarded.summary),
          summaryDegraded: summarized.degraded,
          summaryDegradationReason: summarized.degraded ? summarized.reason : undefined,
          // C02: the summary is generated from this exact lab set.
          labsVersion: 0,
          summaryLabsVersion: 0,
          // B01: durable stage receipts for this ingest.
          ingestStages: {
            receivedAt,
            textReadyAt,
            extractedAt,
            summarizedAt,
            persistedAt: new Date(),
            extractionOutcome: typedExtraction.outcome,
          },
          ocr: fullText.slice(0, 500_000),
          labResults: [],
          sourceLab: metadata.data.sourceLab,
          sourceCountry: metadata.data.sourceCountry,
          reportDate,
          fileHash,
          patientMismatch: mismatch,
          sensitivityFlags,
        }),
    );
    reportId = String(report._id);

    const unitConflicts = detectUnitConflicts(
      normalizedLabs.map((lab) => ({
        canonicalName: lab.canonicalName,
        unit: lab.original?.unit ?? lab.unit,
      })),
    );
    const labIngestAt = new Date();
    const savedLabs = normalizedLabs.length
      ? await tenantRepos(userId).labs.insertMany(
          normalizedLabs.map((lab, idx) => ({
            ...lab,
            pipeline,
            userId,
            // Lean inserts skip Mongoose casting + timestamps (review
            // on #66): cast the subject id explicitly and stamp rows
            // here so subject queries (ObjectId-typed) and uploadedAt
            // derivations behave exactly as the hydrated path.
            profileId: subjectProfileId ? new Types.ObjectId(subjectProfileId) : null,
            createdAt: labIngestAt,
            updatedAt: labIngestAt,
            reportId: report._id,
            // Per-value provenance (Goal 5/7): born-digital text layer is
            // exact text; OCR-path values are model-read and labeled so.
            confidence: textLayer?.usable ? "text" : "ocr",
            unitConflict: unitConflicts[idx] ?? false,
            // Born-digital source location for tap-to-highlight (Goal 5/7);
            // absent on the OCR path - the UI shows an explicit
            // couldn't-locate state instead of guessing.
            sourceSpan: textLayer?.usable
              ? (findSourceSpan(
                  textLayer.items,
                  lab.original?.test ?? lab.test,
                  lab.original?.value ?? lab.value,
                ) ?? undefined)
              : undefined,
          })),
          // Lean insert (10WH): only _id + length are consumed below;
          // skips Mongoose hydration of every lab row (measured
          // ~38ms -> ~8ms per 100 labs). Validation still runs;
          // envelope encryption still applies via the scoped insert.
          { lean: true },
        )
      : [];
    // U07: a strong row overlap with an existing report (same lab or
    // same day) flags a possible duplicate for human review. Never
    // merges; detection failure must not fail the ingest.
    let possibleDuplicateOf: string | null = null;
    try {
      const dayStart = reportDate ? new Date(reportDate) : null;
      if (dayStart) dayStart.setUTCHours(0, 0, 0, 0);
      const dayEnd = dayStart ? new Date(dayStart.getTime() + 86_400_000) : null;
      const candidateFilter: Record<string, unknown> = {
        userId,
        _id: { $ne: report._id },
      };
      if (metadata.data.sourceLab) candidateFilter.sourceLab = metadata.data.sourceLab;
      else if (dayStart && dayEnd) candidateFilter.reportDate = { $gte: dayStart, $lt: dayEnd };
      if (metadata.data.sourceLab || (dayStart && dayEnd)) {
        const candidateReports = await tenantRepos(userId)
          .reports.find(candidateFilter)
          .sort({ createdAt: -1 })
          .limit(5)
          .select("_id")
          .lean();
        if (candidateReports.length > 0) {
          const candidateLabs = await tenantRepos(userId)
            .labs.find({
              userId,
              reportId: { $in: candidateReports.map((r) => r._id) },
            })
            .select("reportId canonicalName test value unit original")
            .lean();
          const byReport = new Map<string, DuplicateRow[]>();
          for (const row of candidateLabs) {
            const key = String(row.reportId);
            const list = byReport.get(key) ?? [];
            list.push(row as DuplicateRow);
            byReport.set(key, list);
          }
          possibleDuplicateOf = findPossibleDuplicate(
            normalizedLabs,
            candidateReports.map((r) => ({
              id: String(r._id),
              rows: byReport.get(String(r._id)) ?? [],
            })),
          );
          if (possibleDuplicateOf) {
            await tenantRepos(userId).reports.updateOne(
              { _id: report._id, userId },
              { $set: { possibleDuplicateOf } },
            );
          }
        }
      }
    } catch (err) {
      logger.warn({ err }, "possible-duplicate detection deferred");
    }
    await appendAuditEvent({
      scope: userId,
      actorId: userId,
      action: "ingest_complete",
      resourceType: "report",
      resourceId: reportId,
      metadata: { labs: savedLabs.length },
    });
    if (savedLabs.length) {
      report.labResults = savedLabs.map((lab) => lab._id);
      await report.save();
    }

    committed = true;
    // The saved report is evidence for reconciliation if cleanup fails.
    await commitReportQuota(reservation).catch(() => logger.warn("Quota finalization deferred"));
    // S3 staged bytes are deleted SYNCHRONOUSLY before responding (PHI
    // bytes must not depend on after() flushing; there is no S3 TTL).
    // Failures are logged, not silently settled away.
    if (chunkSession) {
      await discardS3SessionChunks(chunkSession).catch((err) =>
        logger.warn({ err }, "S3 session chunk discard failed"),
      );
    }
    const enrichmentEntitlements = reservation.entitlements;
    after(async () => {
      // Mongo chunk/session rows off the response path (latency tranche 2):
      // both collections carry TTL expiry as backstop if this never runs.
      if (sessionId) {
        await Promise.allSettled([
          tenantRepos(userId).uploadChunks.deleteMany({ sessionId, userId }),
          tenantRepos(userId).uploadSessions.deleteOne({ _id: sessionId, userId }),
        ]);
      }
      if (!shouldRunEnrichment(enrichmentEntitlements)) return;
      try {
        const enrichment = await extractReportEnrichment(analysisText);
        await Promise.all([
          enrichmentEntitlements.medications && enrichment.medications.length
            ? tenantRepos(userId).medications.insertMany(
                enrichment.medications.map((medication) => ({
                  ...medication,
                  userId,
                  profileId: subjectProfileId,
                  reportId: report._id,
                  // M01: extracted mentions are unconfirmed until the
                  // user confirms current/previous/incorrect.
                  status: "pending",
                  printedText: medication.name,
                  source: "ocr",
                })),
              )
            : [],
          enrichmentEntitlements.education && enrichment.education.length
            ? tenantRepos(userId).educationCards.insertMany(
                enrichment.education.map((card) => ({
                  ...card,
                  userId,
                  reportId: report._id,
                  locale: "en",
                })),
              )
            : [],
        ]);
      } catch (err) {
        logger.warn({ err }, "post-ingest enrichment failed (non-fatal)");
      }
    });

    void track(
      "report_processed",
      { success: true, durationBucket: durationBucket(performance.now() - startedAt) },
      { distinctId: userId },
    );
    return Response.json(
      {
        message: "Report processed and saved",
        report: {
          id: String(report._id),
          fileUrl: report.fileUrl || `/api/reports/${String(report._id)}/file`,
          summary: report.summary,
          summaryDegraded: report.summaryDegraded ?? false,
          summaryDegradationReason: report.summaryDegradationReason ?? null,
          extractionOutcome: report.ingestStages?.extractionOutcome ?? null,
          retentionWarning,
          possibleDuplicateOf: possibleDuplicateOf ?? null,
          ocr: report.ocr,
        },
        labResultCount: savedLabs.length,
        // Enrichment runs post-response via after(); counts populate on next fetch.
        medicationCount: 0,
        educationCount: 0,
      },
      { status: 201 },
    );
  } catch (error) {
    // Concurrent identical upload won the dedupe race (unique index):
    // surface the existing report instead of a 500.
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === 11000
    ) {
      const winner = await tenantRepos(userId)
        .reports.findOne({ userId, fileHash })
        .select("_id")
        .lean()
        .catch(() => null);
      if (winner) {
        return Response.json({
          duplicate: true,
          id: String(winner._id),
          reportId: String(winner._id),
          message: "This report is already in your account.",
        });
      }
    }
    if (error instanceof AiConsentWithdrawnError) {
      return Response.json(
        {
          error:
            "AI processing is turned off in your privacy settings. Your file was not processed — turn AI processing back on in Settings to upload reports.",
          code: error.code,
        },
        { status: 403 },
      );
    }
    if (error instanceof AiProviderKilledError) {
      return Response.json(
        {
          error:
            "AI processing is temporarily unavailable. Your file was not processed — please try again later.",
          code: error.code,
        },
        { status: 503 },
      );
    }
    if (error instanceof AiBudgetExceededError) {
      return Response.json(
        {
          error:
            "You have reached this month's AI processing limit. Your earlier reports remain available.",
          code: error.code,
        },
        { status: 429 },
      );
    }
    if (error instanceof HeicDecodeUnavailableError) {
      return Response.json({ error: error.message, code: error.code }, { status: 422 });
    }
    if (error instanceof OcrUnreadableDocumentError) {
      return Response.json({ error: error.message, code: error.code }, { status: 422 });
    }
    if (error instanceof OcrUnavailableError) {
      return Response.json({ error: error.message, code: error.code }, { status: 503 });
    }
    // Cloudinary rejects corrupt/truncated PDFs and images with { http_code: 400 } (live QA-16).
    const storageHttpCode =
      typeof error === "object" && error !== null
        ? (error as { http_code?: unknown }).http_code
        : undefined;
    const storageMessage =
      typeof error === "object" && error !== null && "message" in error
        ? String((error as { message?: unknown }).message ?? "")
        : "";
    if (
      storageHttpCode === 400 &&
      /invalid pdf|invalid image|corrupt|unsupported|decode/i.test(storageMessage)
    ) {
      return Response.json(
        {
          error:
            "This file could not be read. Try re-exporting it as a PDF or uploading a clear photo.",
          code: "UNREADABLE_DOCUMENT",
        },
        { status: 422 },
      );
    }
    logger.error({ err: error }, "Server-owned report ingest failed");
    void track("report_failed", { errorClass: errorClassOf(error) }, { distinctId: userId });
    return Response.json({ error: "Report processing failed" }, { status: 500 });
  } finally {
    if (!committed) {
      if (reportId) {
        await Promise.allSettled([
          tenantRepos(userId).labs.deleteMany({ reportId, userId }),
          tenantRepos(userId).medications.deleteMany({ reportId, userId }),
          tenantRepos(userId).educationCards.deleteMany({ reportId, userId }),
          tenantRepos(userId).reports.deleteOne({ _id: reportId, userId }),
        ]);
      }
      // If the PUT was still in flight when this attempt failed, let it
      // settle so its object can be destroyed instead of orphaned.
      const settledUpload =
        upload ?? (uploadPromise ? await uploadPromise.catch(() => null) : null);
      await Promise.allSettled([destroyUpload(settledUpload), releaseReportQuota(reservation)]);
      // Resumable-session cleanup (F-SU-30): every non-committed outcome
      // inside the try is terminal for this session (402/422/500, dedupe
      // race). Delete staged bytes now. A retry with a retained key
      // gets a 404 on status and starts a fresh session.
      // Pre-try terminal returns clean up via cleanupSession() above.
      await cleanupSession();
    }
  }
}
