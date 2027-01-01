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

const captureSchema = z
  .object({
    admissionDate: dayString.nullable().optional(),
    dischargeDate: dayString.nullable().optional(),
    instructions: z
      .array(
        z
          .object({
            printedText: z.string().trim().min(1).max(1000),
            certainty: z.enum(["clear", "unclear"]).default("clear"),
            page: z.number().int().min(1).max(10000).optional(),
          })
          .strict(),
      )
      .max(100)
      .default([]),
    followUps: z
      .array(
        z
          .object({
            printedText: z.string().trim().min(1).max(500),
            proposedDay: dayString.nullable().optional(),
            approved: z.boolean().default(false),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  })
  .strict();

/**
 * F08 slice 2: structured discharge capture (owner-transcribed,
 * verbatim). Encounter dates are entered explicitly — relative
 * wording ("review in 2 weeks") is never converted into a date by
 * inference; proposedDay is only what the OWNER entered. Approved
 * follow-ups with a day become F10 tasks at derivation time.
 * Capture locks on review (review-discharge route).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = captureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid discharge capture", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const { admissionDate, dischargeDate } = parsed.data;
  if (admissionDate && dischargeDate && admissionDate > dischargeDate) {
    return NextResponse.json(
      { error: "Admission date cannot be after discharge date.", code: "DATE_ORDER" },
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
    .select("_id profileId documentType discharge")
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "discharge_summary") {
    return NextResponse.json(
      {
        error: "Confirm this document is a discharge summary before capturing it.",
        code: "NOT_DISCHARGE",
      },
      { status: 409 },
    );
  }
  if (doc.discharge?.captureState === "reviewed") {
    return NextResponse.json(
      {
        error: "This discharge capture was already reviewed and is locked.",
        code: "ALREADY_REVIEWED",
      },
      { status: 409 },
    );
  }
  const updated = await repos.medicalDocuments.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    {
      $set: {
        "discharge.version": doc.discharge?.version ?? 1,
        "discharge.captureState": "unreviewed",
        "discharge.admissionDate": admissionDate ?? null,
        "discharge.dischargeDate": dischargeDate ?? null,
        "discharge.instructions": parsed.data.instructions,
        "discharge.followUps": parsed.data.followUps.map((f) => ({
          printedText: f.printedText,
          proposedDay: f.proposedDay ?? null,
          approved: f.approved === true,
        })),
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}
