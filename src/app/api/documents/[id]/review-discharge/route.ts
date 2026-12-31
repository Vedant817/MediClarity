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
 * F08 slice 2 review: locks the discharge transcription. Approved
 * follow-ups with an owner-entered day surface as F10 tasks at
 * derivation time (no task is created here, and nothing is
 * inferred). Idempotent: a second review is a no-op report.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Explicit confirmation is required to review this discharge summary.",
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
  if (doc.documentType !== "discharge_summary") {
    return NextResponse.json(
      {
        error: "Confirm this document is a discharge summary before reviewing it.",
        code: "NOT_DISCHARGE",
      },
      { status: 409 },
    );
  }
  if (doc.discharge?.captureState === "reviewed") {
    return NextResponse.json({ alreadyReviewed: true });
  }
  await repos.medicalDocuments.updateOne(
    { _id: id, userId: subject.subjectOwnerUserId },
    { $set: { "discharge.captureState": "reviewed", reviewedAt: new Date() } },
  );
  const approvedFollowUps = (doc.discharge?.followUps ?? []).filter(
    (f: { approved?: boolean }) => f.approved === true,
  ).length;
  return NextResponse.json({ alreadyReviewed: false, approvedFollowUps });
}
