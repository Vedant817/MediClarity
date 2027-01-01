import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { normalizeDrugName } from "@/lib/medication-interactions";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const reviewSchema = z.object({ confirm: z.literal(true) }).strict();

/**
 * F08 review step (the only path from a prescription document to
 * Medications): with explicit owner confirmation, CLEAR items with
 * a name become PENDING medicine mentions (never active entries,
 * never dosage advice) for that subject. Unclear items and
 * normalized-name duplicates (any status, incl. stopped) are
 * skipped and reported. Marks the transcription reviewed/locked.
 * Idempotent: a second review reports alreadyReviewed.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Explicit confirmation is required to review this prescription.",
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
  const dataOwnerId = subject.subjectOwnerUserId;
  const repos = tenantRepos(dataOwnerId);
  const doc = await repos.medicalDocuments.findOne({ _id: id, userId: dataOwnerId }).lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "prescription") {
    return NextResponse.json(
      {
        error: "Confirm this document is a prescription before reviewing it.",
        code: "NOT_PRESCRIPTION",
      },
      { status: 409 },
    );
  }
  if (doc.prescription?.captureState === "reviewed") {
    return NextResponse.json({ alreadyReviewed: true, added: [], skipped: [] });
  }

  const items = doc.prescription?.items ?? [];
  const existing = await repos.medications
    .find({ userId: dataOwnerId })
    .select("name status")
    .limit(500)
    .lean();
  const existingNames = new Set(existing.map((m) => normalizeDrugName(m.name)).filter(Boolean));

  const added: Array<{ medicationId: string; name: string }> = [];
  const skipped: Array<{ printedText: string; reason: string }> = [];
  for (const item of items) {
    if (item.certainty !== "clear") {
      skipped.push({ printedText: item.printedText, reason: "unclear" });
      continue;
    }
    const name = (item.name ?? "").trim();
    if (!name) {
      skipped.push({ printedText: item.printedText, reason: "no-name" });
      continue;
    }
    const normalized = normalizeDrugName(name);
    if (normalized && existingNames.has(normalized)) {
      skipped.push({ printedText: item.printedText, reason: "duplicate" });
      continue;
    }
    const medication = await repos.medications.create({
      userId: dataOwnerId,
      profileId: doc.profileId ?? null,
      name,
      dose: item.strength ?? undefined,
      frequency: item.frequency ?? undefined,
      source: "manual",
      status: "pending",
      printedText: item.printedText,
    });
    if (normalized) existingNames.add(normalized);
    added.push({ medicationId: String(medication._id), name });
  }

  await repos.medicalDocuments.updateOne(
    { _id: id, userId: dataOwnerId },
    { $set: { "prescription.captureState": "reviewed", reviewedAt: new Date() } },
  );
  return NextResponse.json({ alreadyReviewed: false, added, skipped });
}
