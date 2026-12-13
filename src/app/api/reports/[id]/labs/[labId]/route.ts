import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { normalizeLab } from "@/lib/labs";
import LabCorrection from "@/models/labCorrection";
import LabResult from "@/models/labResult";
import Report from "@/models/report";

export const runtime = "nodejs";

/**
 * Strict body: only value/unit may change. Reference ranges are NEVER
 * client-settable (strict object rejects refMin/refMax/refText and any
 * other field) - ranges remain exactly as printed on the source report.
 */
const correctionSchema = z
  .object({
    value: z.number().finite().optional(),
    unit: z.string().trim().min(1).max(32).optional(),
  })
  .strict()
  .refine((v) => v.value !== undefined || v.unit !== undefined, {
    message: "Nothing to correct: provide a new value and/or unit",
  });

type Ctx = { params: Promise<{ id: string; labId: string }> };

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

async function ownedLab(userId: string, reportId: string, labId: string) {
  // Malformed ids -> not found, never a Mongoose CastError 500 (Tech recheck2).
  if (!OBJECT_ID.test(reportId) || !OBJECT_ID.test(labId)) return null;
  const report = await Report.findOne({ _id: reportId, userId }).select("_id").lean();
  if (!report) return null;
  return LabResult.findOne({ _id: labId, reportId, userId });
}

export async function GET(_req: Request, context: Ctx) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    await connectDB();
    const { id, labId } = await context.params;
    const lab = await ownedLab(userId, id, labId);
    if (!lab) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const corrections = await LabCorrection.find({ labResultId: lab._id, userId })
      .sort({ createdAt: 1 })
      .lean();
    return NextResponse.json({ lab: lab.toObject(), corrections });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: Ctx) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const parsed = correctionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid correction", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    await connectDB();
    const { id, labId } = await context.params;
    const lab = await ownedLab(userId, id, labId);
    if (!lab) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const before = { value: lab.value, unit: lab.unit ?? "" };
    // Re-normalize from the PRINTED fields (never client-supplied ranges):
    // original test/unit/range come from the stored document.
    const normalized = normalizeLab(
      {
        test: lab.original?.test ?? lab.test,
        value: parsed.data.value ?? lab.original?.value ?? lab.value,
        unit: parsed.data.unit ?? lab.original?.unit ?? lab.unit ?? null,
        refMin: lab.original?.refMin ?? lab.refMin ?? null,
        refMax: lab.original?.refMax ?? lab.refMax ?? null,
        refText: lab.refText ?? null,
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
    if (lab.bandLabel && !normalized.bandLabel && lab.refBands?.length) {
      const band = lab.refBands.find((b) => b.label === lab.bandLabel);
      if (band) {
        normalized.bandLabel = band.label;
        if (band.min !== undefined) normalized.refMin = band.min;
        if (band.max !== undefined) normalized.refMax = band.max;
        normalized.flag =
          band.max !== undefined && normalized.value > band.max
            ? "high"
            : band.min !== undefined && normalized.value < band.min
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

    // History row first, lab mutation second, compensating delete on
    // failure: a failed save must never leave a mutated value with no
    // history, nor history for a value that never changed (Tech R5).
    // No transaction: standalone test mongod has none; Atlas could.
    const correction = await LabCorrection.create({
      labResultId: lab._id,
      reportId: id,
      userId,
      before,
      after: { value: normalized.value, unit: normalized.unit ?? "" },
    });
    try {
      Object.assign(lab, normalized);
      lab.confidence = "corrected";
      await lab.save();
    } catch (err) {
      await LabCorrection.deleteOne({ _id: correction._id }).catch(() => {});
      throw err;
    }
    return NextResponse.json({ lab: lab.toObject(), correction });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
