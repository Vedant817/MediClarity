import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { serializeMedicalDocument } from "@/lib/document-organizer";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { PATHOLOGY_REPORT_STATES } from "@/lib/document-organizer";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

const sectionSchema = z
  .object({
    heading: z.string().trim().max(200).optional(),
    verbatimText: z.string().trim().min(1).max(20000),
    page: z.number().int().min(1).max(10000).optional(),
  })
  .strict();

const captureSchema = z
  .object({
    specimenPrintedText: z.string().trim().max(1000).default(""),
    reportState: z
      .enum(PATHOLOGY_REPORT_STATES as unknown as [string, ...string[]])
      .default("final"),
    addendumOfId: z
      .string()
      .regex(/^[0-9a-fA-F]{24}$/)
      .nullable()
      .optional(),
    sections: z.array(sectionSchema).min(1).max(100),
  })
  .strict();

/**
 * F08 slice 4: pathology capture. Source wording, specimen text,
 * printed sections, and report state are preserved separately;
 * an addendum/amended report is its own document linked via
 * addendumOfId (validated same owner+subject+type) — findings are
 * never merged or rewritten. No disease or prognosis is inferred.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = captureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid pathology capture", details: parsed.error.flatten() },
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
    .select("_id profileId documentType pathology")
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "pathology") {
    return NextResponse.json(
      {
        error: "Confirm this document is a pathology report before capturing it.",
        code: "NOT_PATHOLOGY",
      },
      { status: 409 },
    );
  }
  if (doc.pathology?.captureState === "reviewed") {
    return NextResponse.json(
      {
        error: "This pathology capture was already reviewed and is locked.",
        code: "ALREADY_REVIEWED",
      },
      { status: 409 },
    );
  }
  const addendumOfId = parsed.data.addendumOfId ?? null;
  if (addendumOfId) {
    const linked = await repos.medicalDocuments
      .findOne({ _id: addendumOfId, userId: subject.subjectOwnerUserId })
      .select("_id profileId documentType")
      .lean();
    if (
      !linked ||
      linked.documentType !== "pathology" ||
      !profileMatchesSubject(linked.profileId ?? null, subject)
    ) {
      return NextResponse.json(
        { error: "The linked pathology document could not be found.", code: "ADDENDUM_INVALID" },
        { status: 400 },
      );
    }
  }
  const updated = await repos.medicalDocuments.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    {
      $set: {
        "pathology.version": doc.pathology?.version ?? 1,
        "pathology.captureState": "unreviewed",
        "pathology.specimenPrintedText": parsed.data.specimenPrintedText,
        "pathology.reportState": parsed.data.reportState,
        "pathology.addendumOfId": addendumOfId,
        "pathology.sections": parsed.data.sections,
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}
