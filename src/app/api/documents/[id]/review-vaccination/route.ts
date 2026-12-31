import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const reviewSchema = z.object({ confirm: z.literal(true) }).strict();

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
 * F08 slice 3 review: locks the vaccination capture and reports
 * doses that duplicate already-reviewed certificates for the same
 * subject (informational — records are never auto-merged, and no
 * schedule is inferred). Idempotent.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Explicit confirmation is required to review this vaccination certificate.",
        code: "CONFIRM_REQUIRED",
      },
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
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "vaccination_certificate") {
    return NextResponse.json(
      {
        error: "Confirm this document is a vaccination certificate before reviewing it.",
        code: "NOT_VACCINATION",
      },
      { status: 409 },
    );
  }
  if (doc.vaccination?.captureState === "reviewed") {
    return NextResponse.json({ alreadyReviewed: true, duplicates: [] });
  }

  const others = await repos.medicalDocuments
    .find({
      userId: subject.subjectOwnerUserId,
      documentType: "vaccination_certificate",
      _id: { $ne: doc._id },
      "vaccination.captureState": "reviewed",
    })
    .select("_id vaccination.doses profileId")
    .lean();
  const seenKeys = new Set<string>();
  for (const other of others) {
    if (!profileMatchesSubject(other.profileId ?? null, subject)) continue;
    for (const dose of other.vaccination?.doses ?? []) seenKeys.add(doseKey(dose));
  }
  const duplicates = (
    (doc.vaccination?.doses ?? []) as Array<{
      vaccinePrintedText: string;
      administeredDay?: string | null;
      identifier?: string | null;
    }>
  )
    .filter((d) => seenKeys.has(doseKey(d)))
    .map((d) => d.vaccinePrintedText);

  await repos.medicalDocuments.updateOne(
    { _id: id, userId: subject.subjectOwnerUserId },
    { $set: { "vaccination.captureState": "reviewed", reviewedAt: new Date() } },
  );
  return NextResponse.json({ alreadyReviewed: false, duplicates });
}
