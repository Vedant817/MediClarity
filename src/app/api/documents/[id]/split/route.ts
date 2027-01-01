import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { DOCUMENT_TYPES, serializeMedicalDocument } from "@/lib/document-organizer";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

const splitSchema = z
  .object({
    segments: z
      .array(
        z
          .object({
            fromPage: z.number().int().min(1).max(100000),
            toPage: z.number().int().min(1).max(100000),
            documentType: z.enum(DOCUMENT_TYPES as unknown as [string, ...string[]]),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

/**
 * F08 mixed-bundle splitting: one stored original becomes typed
 * child documents by owner-declared page ranges. Children share
 * the parent's stored object (logical ranges, no bytes copied);
 * the parent cannot be deleted while children reference it, and
 * the shared object is destroyed only with its last reference.
 * Segment types are owner-asserted at split time (classified),
 * except "unknown" segments which stay unclassified.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("documentOrganizer")) return featureDisabledResponse("documentOrganizer");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = splitSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid split segments", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const segments = parsed.data.segments;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.fromPage > seg.toPage) {
      return NextResponse.json(
        { error: "Each segment's fromPage must be <= toPage.", code: "SEGMENTS_INVALID" },
        { status: 400 },
      );
    }
    if (i > 0 && seg.fromPage <= segments[i - 1].toPage) {
      return NextResponse.json(
        { error: "Segments must be ascending and non-overlapping.", code: "SEGMENTS_INVALID" },
        { status: 400 },
      );
    }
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
  const parent = await repos.medicalDocuments
    .findOne({ _id: id, userId: subject.subjectOwnerUserId })
    .lean();
  if (!parent || !profileMatchesSubject(parent.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const children = [];
  for (const segment of segments) {
    const classified = segment.documentType !== "unknown";
    const child = await repos.medicalDocuments.create({
      userId: subject.subjectOwnerUserId,
      profileId: parent.profileId ?? null,
      documentType: segment.documentType,
      status: classified ? "classified" : "stored",
      sourceKind: "upload",
      fileUrl: parent.fileUrl ?? null,
      storageId: parent.storageId ?? null,
      storageResourceType: parent.storageResourceType ?? null,
      originalFilename: parent.originalFilename ?? null,
      mimeType: parent.mimeType ?? null,
      suggestedType: segment.documentType,
      classificationConfirmed: classified,
      consentConfirmedAt: parent.consentConfirmedAt,
      sourceDocumentId: parent._id,
      pageRange: { fromPage: segment.fromPage, toPage: segment.toPage },
    });
    children.push(child);
  }
  return NextResponse.json(
    { parentId: String(parent._id), children: children.map(serializeMedicalDocument) },
    { status: 201 },
  );
}
