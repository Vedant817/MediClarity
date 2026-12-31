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
    documentDate: dayString.nullable().optional(),
    receiptRefPrintedText: z.string().trim().max(100).optional(),
    paymentNotePrintedText: z.string().trim().max(500).optional(),
    entries: z
      .array(
        z
          .object({
            printedText: z.string().trim().min(1).max(500),
            amountPrintedText: z.string().trim().max(100).optional(),
            currencyPrintedText: z.string().trim().max(20).optional(),
            certainty: z.enum(["clear", "unreadable"]).default("clear"),
            page: z.number().int().min(1).max(10000).optional(),
          })
          .strict(),
      )
      .max(200)
      .default([]),
  })
  .strict();

/**
 * F08 slice 5: bill/insurance capture. Amounts and currencies are
 * preserved EXACTLY as printed per entry — never parsed, summed,
 * or converted (mixed currencies stay mixed; unreadable amounts
 * stay explicit). No coverage decision is made or implied.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = captureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid billing capture", details: parsed.error.flatten() },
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
    .select("_id profileId documentType billing")
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "bill_insurance") {
    return NextResponse.json(
      {
        error: "Confirm this document is a bill or insurance record before capturing it.",
        code: "NOT_BILLING",
      },
      { status: 409 },
    );
  }
  if (doc.billing?.captureState === "reviewed") {
    return NextResponse.json(
      {
        error: "This billing capture was already reviewed and is locked.",
        code: "ALREADY_REVIEWED",
      },
      { status: 409 },
    );
  }
  const updated = await repos.medicalDocuments.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    {
      $set: {
        "billing.version": doc.billing?.version ?? 1,
        "billing.captureState": "unreviewed",
        "billing.documentDate": parsed.data.documentDate ?? null,
        "billing.receiptRefPrintedText": parsed.data.receiptRefPrintedText ?? null,
        "billing.paymentNotePrintedText": parsed.data.paymentNotePrintedText ?? null,
        "billing.entries": parsed.data.entries,
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}
