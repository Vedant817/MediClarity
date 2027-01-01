import { createHash } from "node:crypto";

import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { normalizeLab, unitKey } from "@/lib/labs";
import { detectUnitConflicts } from "@/lib/report-signals";
import {
  profileMatchesSubject,
  resolveSubject,
  SubjectAccessError,
  type ResolvedSubject,
} from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/**
 * Strict body: only value/unit/test-name may change. Reference ranges
 * are NEVER client-settable (strict object rejects refMin/refMax/refText
 * and any other field) - ranges remain exactly as printed on the
 * source report. A test rename re-derives canonical identity through
 * the curated mapper; the printed row stays in `original` (C04).
 * `operationKey`/`expectedVersion` are write-safety metadata (C03):
 * a lost-response retry with the same key+payload replays instead of
 * duplicating history, and a stale expectedVersion conflicts.
 */
const correctionSchema = z
  .object({
    value: z.number().finite().optional(),
    unit: z.string().trim().min(1).max(32).optional(),
    test: z.string().trim().min(1).max(160).optional(),
    operationKey: z.string().trim().min(8).max(128).optional(),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((v) => v.value !== undefined || v.unit !== undefined || v.test !== undefined, {
    message: "Nothing to correct: provide a new value, unit, and/or test name",
  });

type Ctx = { params: Promise<{ id: string; labId: string }> };

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

async function ownedLab(
  userId: string,
  reportId: string,
  labId: string,
  subject?: ResolvedSubject,
) {
  // Malformed ids -> not found, never a Mongoose CastError 500 (Tech recheck2).
  if (!OBJECT_ID.test(reportId) || !OBJECT_ID.test(labId)) return null;
  const report = await tenantRepos(userId)
    .reports.findOne({ _id: reportId, userId })
    .select("_id profileId")
    .lean();
  if (!report) return null;
  // F01: the lab's report must belong to the resolved subject.
  if (subject && !profileMatchesSubject(report.profileId ?? null, subject)) return null;
  const lab = await tenantRepos(userId)
    .labs.findOne({ _id: labId, reportId, userId })
    .select("+lastCorrectionId");
  // A crash after the versioned save leaves durable evidence on the lab.
  // Recover before reading history or replacing the marker on a later edit.
  if (lab?.lastCorrectionId) {
    await tenantRepos(userId).labCorrections.updateOne(
      { _id: lab.lastCorrectionId, userId, reportId, labResultId: lab._id, state: "pending" },
      { $set: { state: "committed" } },
    );
  }
  return lab;
}

export async function GET(req: Request, context: Ctx) {
  try {
    const { userId: callerId } = await auth();
    if (!callerId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    await connectDB();
    let subject: ResolvedSubject;
    try {
      subject = await resolveSubject(callerId, new URL(req.url).searchParams.get("profile"));
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const userId = subject.subjectOwnerUserId;
    const { id, labId } = await context.params;
    const lab = await ownedLab(userId, id, labId, subject);
    if (!lab) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const corrections = await tenantRepos(userId)
      .labCorrections.find({
        labResultId: lab._id,
        userId,
        state: { $ne: "pending" },
      })
      .sort({ createdAt: 1 })
      .lean();
    return NextResponse.json({ lab: lab.toObject({ useProjection: true }), corrections });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: Ctx) {
  try {
    const { userId: callerId } = await auth();
    if (!callerId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const parsed = correctionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid correction", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    await connectDB();
    // F01: corrections are writes — resolve as forWrite (grantees denied).
    let subject: ResolvedSubject;
    try {
      subject = await resolveSubject(callerId, new URL(request.url).searchParams.get("profile"), {
        forWrite: true,
      });
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const userId = subject.subjectOwnerUserId;
    const { id, labId } = await context.params;
    const lab = await ownedLab(userId, id, labId, subject);
    if (!lab) return NextResponse.json({ error: "Not found" }, { status: 404 });

    // C03 replay/conflict gate, before any write: the same operation
    // key with the same payload returns the already-saved correction;
    // the same key with different values is a client bug, not a retry.
    const operationKey = parsed.data.operationKey;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          value: parsed.data.value ?? null,
          unit: parsed.data.unit ?? null,
          test: parsed.data.test ?? null,
        }),
      )
      .digest("hex");
    if (operationKey) {
      const existing = await tenantRepos(userId)
        .labCorrections.findOne({ userId, labResultId: lab._id, operationKey })
        .lean();
      if (existing) {
        if (existing.fingerprint && existing.fingerprint !== fingerprint) {
          return NextResponse.json(
            {
              error:
                "This edit was already sent with different values — review the current result and try again.",
              code: "OPERATION_KEY_CONFLICT",
            },
            { status: 409 },
          );
        }
        return NextResponse.json({
          lab: lab.toObject({ useProjection: true }),
          correction: existing,
          replayed: true,
        });
      }
    }
    if (parsed.data.expectedVersion !== undefined && parsed.data.expectedVersion !== lab.__v) {
      return NextResponse.json(
        {
          error: "This result was just changed — please review the current value and try again.",
          code: "VERSION_CONFLICT",
        },
        { status: 409 },
      );
    }

    const before = { value: lab.value, unit: lab.unit ?? "", test: lab.test };
    // Re-normalize from the PRINTED fields (never client-supplied ranges):
    // original test/unit/range come from the stored document.
    //
    // Partial-correction semantics (SysDesign measured bug): an omitted
    // field means "keep the CURRENT stored value", never "revert to the
    // printed original" - the printed snapshot is immutable provenance.
    // An entered value is in the unit sent with it; an omitted unit means
    // the stored unit (what the client sees). The normalizer is fed in
    // PRINTED space (refText/bands are printed), converting stored-space
    // entries back via the ingest-applied factor (stored/original).
    const printedUnit = lab.original?.unit ?? lab.unit ?? null;
    const storedUnit = lab.unit ?? null;
    // Persisted ingest factor (Clinical delta MAJOR): deriving it as
    // value/original drifts after the first correction, because value
    // changes while original is immutable. Legacy rows without the
    // persisted factor recompute it deterministically from the printed
    // original through the same curated conversion.
    const storedFactor =
      lab.normalization?.conversionFactor ??
      (lab.normalization?.unitConverted && lab.original?.value
        ? (() => {
            const probe = normalizeLab({
              test: lab.original.test,
              value: lab.original.value,
              unit: lab.original.unit ?? null,
              refMin: lab.original.refMin ?? null,
              refMax: lab.original.refMax ?? null,
              flag: null,
            });
            return probe.normalization.unitConverted && lab.original.value
              ? probe.value / lab.original.value
              : 1;
          })()
        : 1);
    const enteredUnit = parsed.data.unit ?? storedUnit;
    // Unit identity is case/format-insensitive (unitKey): clients echo the
    // unit string as displayed (e.g. conversion.from "mg/dl" vs printed
    // "mg/dL") — a strict !== read that as a unit CHANGE and silently
    // dropped the printed range + flag (wave-2 mobile retest).
    const unitRebased =
      parsed.data.unit !== undefined &&
      unitKey(parsed.data.unit) !== unitKey(printedUnit ?? "") &&
      unitKey(parsed.data.unit) !== unitKey(storedUnit ?? "");
    let inputValue = parsed.data.value ?? lab.value;
    let inputUnit: string | null = printedUnit;
    if (unitRebased) {
      inputUnit = parsed.data.unit ?? null;
    } else if (storedFactor !== 1) {
      inputValue =
        parsed.data.value !== undefined
          ? unitKey(enteredUnit ?? "") === unitKey(storedUnit ?? "")
            ? parsed.data.value / storedFactor
            : parsed.data.value
          : lab.value / storedFactor;
    }
    const normalized = normalizeLab(
      {
        // C04: a user-supplied test rename re-derives identity through
        // the curated mapper; the printed name stays in `original`.
        test: parsed.data.test ?? lab.original?.test ?? lab.test,
        value: inputValue,
        unit: inputUnit,
        // Do not compare a rebased unit against a printed range in the old unit (prevents bogus flags).
        refMin: unitRebased ? null : (lab.original?.refMin ?? lab.refMin ?? null),
        refMax: unitRebased ? null : (lab.original?.refMax ?? lab.refMax ?? null),
        refText: unitRebased ? null : (lab.refText ?? null),
        flag: null,
        printedCritical: lab.labMarkedCritical ? true : undefined,
        patientAge: null,
        patientSex: null,
        reportDate: lab.date ? new Date(lab.date).toISOString().slice(0, 10) : null,
        source: lab.source ?? "ocr",
        sourceLab: lab.sourceLab ?? null,
        sourceCountry: lab.sourceCountry ?? null,
      },
      lab.date ?? new Date(),
    );
    // Provenance preservation (Clinical recheck N8): re-normalization has
    // no patient age/sex (not stored), so a multi-band row would lose its
    // selected band and flag. Restore the printed band + flag provenance
    // from the stored row, recomputing the flag against that printed band.
    // Restore whenever the normalizer did not select the STORED band:
    // with no age/sex it can pick a different rule-less band (Clinical M3).
    if (
      !unitRebased &&
      lab.bandLabel &&
      normalized.bandLabel !== lab.bandLabel &&
      lab.refBands?.length
    ) {
      const band = lab.refBands.find((b) => b.label === lab.bandLabel);
      if (band) {
        normalized.bandLabel = band.label;
        // refBands are PRINTED units; scale bounds into stored space with
        // the ingest-applied factor, then compare the normalized (stored-
        // space) value against them (Tech delta must-fix).
        const scale = (n: number) => Number((n * storedFactor).toPrecision(8));
        if (band.min !== undefined) normalized.refMin = scale(band.min);
        if (band.max !== undefined) normalized.refMax = scale(band.max);
        normalized.flag =
          band.max !== undefined && normalized.value > scale(band.max)
            ? "high"
            : band.min !== undefined && normalized.value < scale(band.min)
              ? "low"
              : band.min !== undefined || band.max !== undefined
                ? "normal"
                : "unknown";
      }
    }
    normalized.flagAsPrinted = lab.flagAsPrinted ?? normalized.flagAsPrinted;
    normalized.flagDiscrepancy = lab.flagDiscrepancy ?? normalized.flagDiscrepancy;
    // `original` is the row exactly as printed; corrections live in the
    // current fields + LabCorrection history, not in the printed snapshot.
    if (lab.original) normalized.original = lab.original;

    // unitConflict is ingest-time state; a unit correction can create or
    // resolve a same-report conflict, so recompute it against siblings
    // (SysDesign minor) instead of leaving a stale badge.
    const siblings = await tenantRepos(userId)
      .labs.find({ reportId: lab.reportId, userId })
      .select("canonicalName unit original")
      .lean();
    const conflictFlags = detectUnitConflicts(
      siblings.map((sib) =>
        String(sib._id) === String(lab._id)
          ? {
              canonicalName: normalized.canonicalName,
              unit: normalized.original?.unit ?? normalized.unit,
            }
          : {
              canonicalName: sib.canonicalName,
              unit: sib.original?.unit ?? sib.unit,
            },
      ),
    );
    const selfIndex = siblings.findIndex((sib) => String(sib._id) === String(lab._id));
    const recomputedUnitConflict = selfIndex >= 0 ? (conflictFlags[selfIndex] ?? false) : false;

    // Pending rows are invisible until the versioned lab save succeeds.
    let correction;
    try {
      correction = await tenantRepos(userId).labCorrections.create({
        state: "pending",
        labResultId: lab._id,
        reportId: id,
        userId,
        before,
        after: {
          value: normalized.value,
          unit: normalized.unit ?? "",
          test: normalized.test,
        },
        operationKey: operationKey ?? undefined,
        fingerprint: operationKey ? fingerprint : undefined,
      });
    } catch (err) {
      // Concurrent same-key writer won the unique index: replay or
      // conflict exactly like the pre-write lookup above.
      if (operationKey && (err as { code?: unknown }).code === 11000) {
        const existing = await tenantRepos(userId)
          .labCorrections.findOne({ userId, labResultId: lab._id, operationKey })
          .lean();
        if (existing && (!existing.fingerprint || existing.fingerprint === fingerprint)) {
          return NextResponse.json({
            lab: lab.toObject({ useProjection: true }),
            correction: existing,
            replayed: true,
          });
        }
        return NextResponse.json(
          {
            error:
              "This edit was already sent with different values — review the current result and try again.",
            code: "OPERATION_KEY_CONFLICT",
          },
          { status: 409 },
        );
      }
      throw err;
    }
    try {
      Object.assign(lab, normalized);
      lab.unitConflict = recomputedUnitConflict;
      lab.confidence = "corrected";
      lab.lastCorrectionId = correction._id;
      await lab.save();
    } catch (err) {
      // An unknown write outcome may already have persisted the marker.
      // Concurrent correction won the version race: retryable conflict,
      // not a 500 (F-SU-30 optimistic concurrency).
      if (err instanceof Error && err.name === "VersionError") {
        await tenantRepos(userId)
          .labCorrections.deleteOne({ _id: correction._id, userId, state: "pending" })
          .catch(() => {});
        return NextResponse.json(
          {
            error: "This result was just changed — please review the current value and try again.",
            code: "VERSION_CONFLICT",
          },
          { status: 409 },
        );
      }
      throw err;
    }
    // C02: the lab set changed — summaries generated from the previous
    // set are stale until regenerated. Best-effort: the correction is
    // already committed, a failed increment only delays the label.
    await tenantRepos(userId)
      .reports.updateOne({ _id: id, userId }, { $inc: { labsVersion: 1 } })
      .catch(() => logger.warn("labsVersion increment deferred after correction"));
    let state = "pending";
    try {
      const result = await tenantRepos(userId).labCorrections.updateOne(
        { _id: correction._id, userId, reportId: id, labResultId: lab._id, state: "pending" },
        { $set: { state: "committed" } },
      );
      if (result.matchedCount) state = "committed";
    } catch {
      logger.warn("Correction history finalization deferred");
    }
    return NextResponse.json({
      lab: lab.toObject({ useProjection: true }),
      correction: { ...correction.toObject(), state },
    });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
