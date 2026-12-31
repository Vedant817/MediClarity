import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import {
  classifyDocumentHeuristic,
  DOCUMENT_TYPES,
  serializeMedicalDocument,
} from "@/lib/document-organizer";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { storage as uploader } from "@/lib/storage";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";
import { stripImageMetadata, validateReportFile } from "@/lib/upload-security";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

function gated() {
  return isFeatureEnabled("documentOrganizer")
    ? null
    : featureDisabledResponse("documentOrganizer");
}

async function resolveDocSubject(
  request: Request,
  userId: string,
  forWrite: boolean,
): Promise<Awaited<ReturnType<typeof resolveSubject>> | null> {
  try {
    return await resolveSubject(userId, new URL(request.url).searchParams.get("profile"), {
      forWrite,
    });
  } catch (error) {
    if (error instanceof SubjectAccessError) return null;
    throw error;
  }
}

/** F08: list stored documents for the resolved subject, optionally by confirmed type. */
export async function GET(request: Request) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const typeParam = new URL(request.url).searchParams.get("type")?.trim() ?? "";
  if (typeParam && !(DOCUMENT_TYPES as readonly string[]).includes(typeParam)) {
    return NextResponse.json({ error: "Unknown document type" }, { status: 400 });
  }
  const sourceParam = new URL(request.url).searchParams.get("sourceDocumentId")?.trim() ?? "";
  if (sourceParam && !/^[0-9a-fA-F]{24}$/.test(sourceParam)) {
    return NextResponse.json({ error: "Invalid sourceDocumentId" }, { status: 400 });
  }
  await connectDB();
  const subject = await resolveDocSubject(request, userId, false);
  if (!subject) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const subjFilter = subjectMongoFilter(subject);
  const filter: Record<string, unknown> = typeParam
    ? { userId: subject.subjectOwnerUserId, documentType: typeParam }
    : { userId: subject.subjectOwnerUserId };
  if (sourceParam) filter.sourceDocumentId = sourceParam;
  const documents = await tenantRepos(subject.subjectOwnerUserId)
    .medicalDocuments.find(
      Object.keys(subjFilter).length > 0 ? { $and: [filter, subjFilter] } : filter,
    )
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  return NextResponse.json({
    documents: documents.map(serializeMedicalDocument),
    ...(subject.vaultEnabled
      ? {
          subject: {
            profileId: subject.subjectProfileId,
            isSelf: subject.isSelf,
            viaGrant: subject.viaGrant,
            access: subject.access,
          },
        }
      : {}),
  });
}

/**
 * F08: store an original document on the DOCUMENT-ONLY path
 * (folder med_insight_documents, MedicalDocument collection).
 * No OCR, no extraction, no lab rows — interpretation stays
 * disabled until the owner confirms the type and reviews any
 * transcribed items. Consent confirmation is required.
 */
export async function POST(request: Request) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "A multipart document upload is required" }, { status: 400 });
  }
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No document file was provided" }, { status: 400 });
  }
  if (formData.get("consentConfirmed") !== "true") {
    return NextResponse.json(
      {
        error: "Confirm you have the right to store this document in your account.",
        code: "CONSENT_REQUIRED",
      },
      { status: 400 },
    );
  }
  const requestedProfile = formData.get("profileId");
  await connectDB();
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(
      userId,
      typeof requestedProfile === "string" ? requestedProfile : null,
      { forWrite: true },
    );
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }

  let bytes: Uint8Array;
  try {
    bytes = await validateReportFile(file);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid document file" },
      { status: 400 },
    );
  }
  try {
    if (file.type.startsWith("image/")) {
      bytes = await stripImageMetadata(bytes, file.type);
    }
    const mime = file.type.split(";")[0].trim() || "application/octet-stream";
    const dataUri = `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
    const uploaded = await uploader.upload(dataUri, {
      invalidate: true,
      resource_type: "auto",
      folder: "med_insight_documents",
      type: "authenticated",
      use_filename: false,
      unique_filename: true,
    });
    const suggestion = classifyDocumentHeuristic({ filename: file.name, mimeType: file.type });
    const doc = await tenantRepos(subject.subjectOwnerUserId).medicalDocuments.create({
      userId: subject.subjectOwnerUserId,
      profileId: subject.vaultEnabled ? subject.subjectProfileId : null,
      documentType: "unknown",
      status: "stored",
      sourceKind: "upload",
      fileUrl: uploaded.secure_url,
      storageId: uploaded.public_id,
      storageResourceType: uploaded.resource_type,
      originalFilename: file.name.slice(0, 255),
      mimeType: file.type.slice(0, 100),
      suggestedType: suggestion.suggestedType,
      classificationConfirmed: false,
      consentConfirmedAt: new Date(),
    });
    return NextResponse.json({ document: serializeMedicalDocument(doc) }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Could not store the document" }, { status: 502 });
  }
}
