import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { DOCUMENT_TYPES, serializeMedicalDocument } from "@/lib/document-organizer";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { storage as uploader } from "@/lib/storage";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

function gated() {
  return isFeatureEnabled("documentOrganizer")
    ? null
    : featureDisabledResponse("documentOrganizer");
}

async function loadDocument(
  request: Request,
  userId: string,
  id: string,
  forWrite: boolean,
): Promise<
  | { subject: Awaited<ReturnType<typeof resolveSubject>>; doc: never }
  | { subject: Awaited<ReturnType<typeof resolveSubject>>; doc: unknown }
  | null
> {
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"), {
      forWrite,
    });
  } catch (error) {
    if (error instanceof SubjectAccessError) return null;
    throw error;
  }
  if (!OBJECT_ID.test(id)) return null;
  await connectDB();
  const doc = await tenantRepos(subject.subjectOwnerUserId)
    .medicalDocuments.findOne({ _id: id, userId: subject.subjectOwnerUserId })
    .lean();
  if (!doc || !profileMatchesSubject(doc.profileId ?? null, subject)) return null;
  return { subject, doc };
}

/** F08: one stored document (subject-scoped; foreign/mismatched ids 404). */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const loaded = await loadDocument(request, userId, id, false);
  if (!loaded) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(loaded.doc as never) });
}

const classifySchema = z
  .object({ documentType: z.enum(DOCUMENT_TYPES as unknown as [string, ...string[]]) })
  .strict();

/** F08: owner confirms (or corrects) the document type. Write-resolved. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const parsed = classifySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid classification" }, { status: 400 });
  }
  const loaded = await loadDocument(request, userId, id, true);
  if (!loaded) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const updated = await tenantRepos(
    loaded.subject.subjectOwnerUserId,
  ).medicalDocuments.findOneAndUpdate(
    { _id: id, userId: loaded.subject.subjectOwnerUserId },
    {
      $set: {
        documentType: parsed.data.documentType,
        status: "classified",
        classificationConfirmed: true,
      },
    },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: serializeMedicalDocument(updated) });
}

/** F08: delete the stored original + document row (owner write). */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const loaded = await loadDocument(request, userId, id, true);
  if (!loaded) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const doc = loaded.doc as { storageId?: string | null; storageResourceType?: string | null };
  const repos = tenantRepos(loaded.subject.subjectOwnerUserId);
  // F08 split guard: a parent with live split children cannot be
  // deleted (children share its stored object by page range).
  const childCount = await repos.medicalDocuments.countDocuments({ sourceDocumentId: id });
  if (childCount > 0) {
    return NextResponse.json(
      { error: "Delete its split children first.", code: "HAS_CHILDREN" },
      { status: 409 },
    );
  }
  let storageDestroyed = false;
  // Shared object: destroy only with the last referencing document.
  const sharedRefs = doc.storageId
    ? await repos.medicalDocuments.countDocuments({
        storageId: doc.storageId,
        _id: { $ne: id },
      })
    : 0;
  if (doc.storageId && sharedRefs === 0) {
    try {
      await uploader.destroy(doc.storageId, {
        resource_type: doc.storageResourceType ?? undefined,
      });
      storageDestroyed = true;
    } catch {
      storageDestroyed = false;
    }
  }
  await tenantRepos(loaded.subject.subjectOwnerUserId).medicalDocuments.deleteOne({
    _id: id,
    userId: loaded.subject.subjectOwnerUserId,
  });
  return NextResponse.json({ deleted: true, storageDestroyed });
}
