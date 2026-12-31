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

/**
 * F08 slice 5 review: locks the dental/eye capture and reports
 * side conflicts (same printed tooth notation recorded with
 * different printed sides). Conflicts are surfaced, never
 * resolved — both entries stay exactly as printed.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Explicit confirmation is required to review this dental/eye record.",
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
  if (doc.documentType !== "dental_eye") {
    return NextResponse.json(
      {
        error: "Confirm this document is a dental or eye record before reviewing it.",
        code: "NOT_DENTAL_EYE",
      },
      { status: 409 },
    );
  }
  if (doc.dentalEye?.captureState === "reviewed") {
    return NextResponse.json({ alreadyReviewed: true, conflicts: [] });
  }

  const sidesByTooth = new Map<string, Set<string>>();
  for (const entry of doc.dentalEye?.entries ?? []) {
    const tooth = (entry.toothNotationPrintedText ?? "").trim();
    const side = (entry.sidePrintedText ?? "").trim().toLowerCase();
    if (!tooth || !side) continue;
    const set = sidesByTooth.get(tooth) ?? new Set<string>();
    set.add(side);
    sidesByTooth.set(tooth, set);
  }
  const conflicts = [...sidesByTooth.entries()]
    .filter(([, sides]) => sides.size > 1)
    .map(([tooth]) => tooth);

  await repos.medicalDocuments.updateOne(
    { _id: id, userId: subject.subjectOwnerUserId },
    { $set: { "dentalEye.captureState": "reviewed", reviewedAt: new Date() } },
  );
  return NextResponse.json({ alreadyReviewed: false, conflicts });
}
