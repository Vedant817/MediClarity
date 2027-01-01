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

function receiptKey(doc: {
  billing?: { receiptRefPrintedText?: string | null; documentDate?: string | null } | null;
}): string {
  return [
    (doc.billing?.receiptRefPrintedText ?? "").trim().toLowerCase(),
    doc.billing?.documentDate ?? "",
  ].join("::");
}

/**
 * F08 slice 5 review: locks the billing capture and reports
 * duplicate receipts (same printed ref + date on another reviewed
 * document for the same subject). Informational only — records
 * are never merged, amounts are never summed, and no coverage
 * decision is made.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Explicit confirmation is required to review this bill.", code: "CONFIRM_REQUIRED" },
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
  if (doc.documentType !== "bill_insurance") {
    return NextResponse.json(
      {
        error: "Confirm this document is a bill or insurance record before reviewing it.",
        code: "NOT_BILLING",
      },
      { status: 409 },
    );
  }
  if (doc.billing?.captureState === "reviewed") {
    return NextResponse.json({ alreadyReviewed: true, duplicates: [] });
  }

  const key = receiptKey(doc);
  const duplicates: string[] = [];
  if (key !== "::") {
    const others = await repos.medicalDocuments
      .find({
        userId: subject.subjectOwnerUserId,
        documentType: "bill_insurance",
        _id: { $ne: doc._id },
        "billing.captureState": "reviewed",
      })
      .select("_id billing.receiptRefPrintedText billing.documentDate profileId")
      .lean();
    for (const other of others) {
      if (!profileMatchesSubject(other.profileId ?? null, subject)) continue;
      if (receiptKey(other) === key) duplicates.push(String(other._id));
    }
  }

  await repos.medicalDocuments.updateOne(
    { _id: id, userId: subject.subjectOwnerUserId },
    { $set: { "billing.captureState": "reviewed", reviewedAt: new Date() } },
  );
  return NextResponse.json({ alreadyReviewed: false, duplicates });
}
