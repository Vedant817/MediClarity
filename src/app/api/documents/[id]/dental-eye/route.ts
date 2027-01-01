import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { serializeMedicalDocument } from "@/lib/document-organizer";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { calendarDay } from "@/lib/report-date";
import { DENTAL_EYE_SPECIALTIES } from "@/lib/document-organizer";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

const dayString = z
  .string()
  .trim()
  .refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && calendarDay(v) === v, {
    message: "must be a real YYYY-MM-DD date",
  });

const captureSchema = z
  .object({
    specialty: z
      .enum(DENTAL_EYE_SPECIALTIES as unknown as [string, ...string[]])
      .default("unknown"),
    recordDate: dayString.nullable().optional(),
    entries: z
      .array(
        z
          .object({
            printedText: z.string().trim().min(1).max(1000),
            sidePrintedText: z.string().trim().max(100).optional(),
            toothNotationPrintedText: z.string().trim().max(100).optional(),
            certainty: z.enum(["clear", "ambiguous"]).default("clear"),
            page: z.number().int().min(1).max(10000).optional(),
          })
          .strict(),
      )
      .max(200)
      .default([]),
  })
  .strict();

/**
 * F08 slice 5: dental/eye capture. Specialty, side, and tooth
 * notation are preserved EXACTLY as printed — conflicting sides
 * and ambiguous codes stay as written (neither confirmed nor
 * denied, never mapped to a code system by inference).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = captureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid dental/eye capture", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const { id } = await context.params;
  if (!OBJECT_ID.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await connectDB();
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"), {
      forWrite: true,
    });
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const repos = tenantRepos(subject.subjectOwnerUserId);
  const doc = await repos.medicalDocuments
    .findOne({ _id: id, userId: subject.subjectOwnerUserId })
    .select("_id profileId documentType dentalEye")
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "dental_eye") {
    return NextResponse.json(
      {
        error: "Confirm this document is a dental or eye record before capturing it.",
        code: "NOT_DENTAL_EYE",
      },
      { status: 409 },
    );
  }
  if (doc.dentalEye?.captureState === "reviewed") {
    return NextResponse.json(
      {
        error: "This dental/eye capture was already reviewed and is locked.",
        code: "ALREADY_REVIEWED",
      },
      { status: 409 },
    );
  }
  const updated = await repos.medicalDocuments.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    {
      $set: {
        "dentalEye.version": doc.dentalEye?.version ?? 1,
        "dentalEye.captureState": "unreviewed",
        "dentalEye.specialty": parsed.data.specialty,
        "dentalEye.recordDate": parsed.data.recordDate ?? null,
        "dentalEye.entries": parsed.data.entries,
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}
