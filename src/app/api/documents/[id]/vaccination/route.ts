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
    doses: z
      .array(
        z
          .object({
            vaccinePrintedText: z.string().trim().min(1).max(300),
            administeredDay: dayString.nullable().optional(),
            doseLabel: z.string().trim().max(100).optional(),
            organization: z.string().trim().max(200).optional(),
            identifier: z.string().trim().max(100).optional(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

function doseKey(dose: {
  vaccinePrintedText: string;
  administeredDay?: string | null;
  identifier?: string | null;
}): string {
  return [
    dose.vaccinePrintedText.trim().toLowerCase(),
    dose.administeredDay ?? "",
    (dose.identifier ?? "").trim().toLowerCase(),
  ].join("::");
}

/**
 * F08 slice 3: vaccination-certificate capture. Everything is
 * preserved exactly as printed (vaccine name, date, dose label,
 * organization, certificate identifier). Uncertain dates stay
 * null — no schedule is ever inferred from them, and this slice
 * creates no tasks or reminders from doses. Duplicate doses
 * within one capture are rejected; cross-document duplicates are
 * reported at review.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = captureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid vaccination capture", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const seen = new Set<string>();
  for (const dose of parsed.data.doses) {
    const key = doseKey(dose);
    if (seen.has(key)) {
      return NextResponse.json(
        { error: "Duplicate dose entry in this capture.", code: "DUPLICATE_DOSE" },
        { status: 400 },
      );
    }
    seen.add(key);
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
    .select("_id profileId documentType vaccination")
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "vaccination_certificate") {
    return NextResponse.json(
      {
        error: "Confirm this document is a vaccination certificate before capturing it.",
        code: "NOT_VACCINATION",
      },
      { status: 409 },
    );
  }
  if (doc.vaccination?.captureState === "reviewed") {
    return NextResponse.json(
      {
        error: "This vaccination capture was already reviewed and is locked.",
        code: "ALREADY_REVIEWED",
      },
      { status: 409 },
    );
  }
  const updated = await repos.medicalDocuments.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    {
      $set: {
        "vaccination.version": doc.vaccination?.version ?? 1,
        "vaccination.captureState": "unreviewed",
        "vaccination.doses": parsed.data.doses.map((d) => ({
          vaccinePrintedText: d.vaccinePrintedText,
          administeredDay: d.administeredDay ?? null,
          doseLabel: d.doseLabel ?? null,
          organization: d.organization ?? null,
          identifier: d.identifier ?? null,
        })),
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}
