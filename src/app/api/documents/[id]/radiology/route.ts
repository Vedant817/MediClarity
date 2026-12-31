import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { serializeMedicalDocument } from "@/lib/document-organizer";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { calendarDay } from "@/lib/report-date";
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

const sectionSchema = z
  .object({
    heading: z.string().trim().max(200).optional(),
    verbatimText: z.string().trim().min(1).max(20000),
    page: z.number().int().min(1).max(10000).optional(),
  })
  .strict();

const captureSchema = z
  .object({
    studyDate: dayString.nullable().optional(),
    sections: z.array(sectionSchema).min(1).max(100),
  })
  .strict();

/**
 * F08 slice 4: radiology TEXT capture. Findings/impressions are
 * stored as exact quotations — negation, uncertainty, laterality
 * and comparisons survive byte-for-byte because nothing parses or
 * paraphrases them. Raw scan images receive NO interpretation:
 * the stored original is a document, never an interpreted result,
 * and no tasks/labs are derived from it.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = captureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid radiology capture", details: parsed.error.flatten() },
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
    .select("_id profileId documentType radiology")
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "radiology_text") {
    return NextResponse.json(
      {
        error: "Confirm this document is a radiology report before capturing it.",
        code: "NOT_RADIOLOGY",
      },
      { status: 409 },
    );
  }
  if (doc.radiology?.captureState === "reviewed") {
    return NextResponse.json(
      {
        error: "This radiology capture was already reviewed and is locked.",
        code: "ALREADY_REVIEWED",
      },
      { status: 409 },
    );
  }
  const updated = await repos.medicalDocuments.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    {
      $set: {
        "radiology.version": doc.radiology?.version ?? 1,
        "radiology.captureState": "unreviewed",
        "radiology.studyDate": parsed.data.studyDate ?? null,
        "radiology.sections": parsed.data.sections,
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}
