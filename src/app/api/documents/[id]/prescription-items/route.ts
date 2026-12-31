import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { serializeMedicalDocument } from "@/lib/document-organizer";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

const itemsSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            printedText: z.string().trim().min(1).max(500),
            name: z.string().trim().max(200).optional(),
            strength: z.string().trim().max(100).optional(),
            frequency: z.string().trim().max(160).optional(),
            instructions: z.string().trim().max(500).optional(),
            certainty: z.enum(["clear", "unclear"]).default("clear"),
            page: z.number().int().min(1).max(10000).optional(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

/**
 * F08: replace the verbatim prescription transcription while it is
 * still unreviewed. Printed text is stored exactly as entered;
 * nothing here reaches Medications — that happens only through
 * the explicit review step, and only for clear items.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = itemsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid prescription items", details: parsed.error.flatten() },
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
    .select("_id profileId documentType prescription")
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (doc.documentType !== "prescription") {
    return NextResponse.json(
      {
        error: "Confirm this document is a prescription before transcribing items.",
        code: "NOT_PRESCRIPTION",
      },
      { status: 409 },
    );
  }
  if (doc.prescription?.captureState === "reviewed") {
    return NextResponse.json(
      { error: "These items were already reviewed and are locked.", code: "ALREADY_REVIEWED" },
      { status: 409 },
    );
  }
  const updated = await repos.medicalDocuments.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    {
      $set: {
        "prescription.version": doc.prescription?.version ?? 1,
        "prescription.captureState": "unreviewed",
        "prescription.items": parsed.data.items,
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}
