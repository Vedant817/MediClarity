import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { calendarDay } from "@/lib/report-date";
import {
  normalizeQuestions,
  OBJECT_ID_RE,
  serializeVisitDraft,
  snapshotPacketVersions,
  validateVisitSelection,
} from "@/lib/visit-preparation";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const questionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    text: z.string().trim().min(1).max(500),
    discussed: z.boolean().optional(),
    sourceEvidence: z.unknown().optional(),
  })
  .strict();

const dayString = z
  .string()
  .trim()
  .refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && calendarDay(v) === v, {
    message: "must be a real YYYY-MM-DD date",
  });

const patchSchema = z
  .object({
    appointmentId: z
      .string()
      .trim()
      .refine((v) => OBJECT_ID_RE.test(v), { message: "invalid appointment id" })
      .nullable()
      .optional(),
    title: z.string().trim().max(120).optional(),
    visitDate: dayString.nullable().optional(),
    reportIds: z.array(z.string()).max(20).optional(),
    concerns: z.string().trim().max(1000).optional(),
    notes: z.string().trim().max(4000).optional(),
    consultationNotes: z.string().trim().max(4000).optional(),
    questions: z.array(questionSchema).max(50).optional(),
    followUp: z
      .object({
        text: z.string().trim().max(300).optional(),
        day: dayString.optional(),
        approved: z.boolean().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    status: z.enum(["draft", "completed"]).optional(),
    /** After a fresh packet preview, re-snapshot source versions. */
    refreshPacketVersions: z.boolean().optional(),
  })
  .strict();

function gated() {
  return isFeatureEnabled("visitPreparation") ? null : featureDisabledResponse("visitPreparation");
}

async function loadOwned(dataOwnerId: string, id: string) {
  if (!OBJECT_ID_RE.test(id)) return null;
  await connectDB();
  return tenantRepos(dataOwnerId).visitPreparations.findOne({ _id: id, userId: dataOwnerId });
}

/**
 * F01: resolve the subject for this request (deny-by-default).
 * Returns null after sending the opaque 404 response.
 */
async function resolveDraftSubject(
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

/** F03+F01: one draft, subject-scoped (foreign/mismatched ids are opaque 404s). */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const subject = await resolveDraftSubject(request, userId, false);
  if (!subject) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { id } = await context.params;
  const draft = await loadOwned(subject.subjectOwnerUserId, id);
  if (!draft || !profileMatchesSubject(draft.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ visitPreparation: serializeVisitDraft(draft) });
}

/**
 * F03: edit a draft — fields, question order/content/discussed,
 * consultation notes, follow-up proposal, status. Changing the
 * report selection re-validates ownership and re-snapshots source
 * versions; `refreshPacketVersions` does the same after a preview.
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  // F01: edits are writes — grantees denied, subject must match the draft.
  const subject = await resolveDraftSubject(request, userId, true);
  if (!subject) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const draft = await loadOwned(subject.subjectOwnerUserId, id);
  if (!draft || !profileMatchesSubject(draft.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid visit preparation update", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const data = parsed.data;
  const update: Record<string, unknown> = {};
  if (data.appointmentId !== undefined) update.appointmentId = data.appointmentId;
  if (data.title !== undefined) update.title = data.title;
  if (data.visitDate !== undefined) update.visitDate = data.visitDate;
  if (data.concerns !== undefined) update.concerns = data.concerns;
  if (data.notes !== undefined) update.notes = data.notes;
  if (data.consultationNotes !== undefined) update.consultationNotes = data.consultationNotes;
  if (data.status !== undefined) update.status = data.status;
  if (data.followUp !== undefined) update.followUp = data.followUp;
  if (data.questions !== undefined) {
    const questions = normalizeQuestions(data.questions);
    if (!questions) {
      return NextResponse.json(
        { error: "Invalid questions", code: "QUESTIONS_INVALID" },
        { status: 400 },
      );
    }
    update.questions = questions;
  }

  const selectionChanged = data.reportIds !== undefined || data.appointmentId !== undefined;
  if (selectionChanged || data.refreshPacketVersions === true) {
    const selection = await validateVisitSelection(subject.subjectOwnerUserId, {
      appointmentId:
        data.appointmentId !== undefined
          ? data.appointmentId
          : draft.appointmentId
            ? String(draft.appointmentId)
            : null,
      reportIds: data.reportIds ?? (draft.reportIds ?? []).map(String),
    });
    if (!selection.ok) {
      return NextResponse.json({ error: selection.error, code: selection.code }, { status: 400 });
    }
    // F01: every selected report must belong to the draft's subject.
    if (selection.reports.some((r) => !profileMatchesSubject(r.profileId ?? null, subject))) {
      return NextResponse.json(
        { error: "Selected reports could not be found", code: "SELECTION_INVALID" },
        { status: 400 },
      );
    }
    if (data.reportIds !== undefined) update.reportIds = [...new Set(data.reportIds)];
    update.packetVersions = snapshotPacketVersions(selection.reports);
  }

  const updated = await tenantRepos(subject.subjectOwnerUserId).visitPreparations.findOneAndUpdate(
    { _id: id, userId: subject.subjectOwnerUserId },
    { $set: update },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ visitPreparation: serializeVisitDraft(updated) });
}

/** F03: delete a draft (private preparation only; reports untouched). F01: write-resolved + subject-matched. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!OBJECT_ID_RE.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const subject = await resolveDraftSubject(request, userId, true);
  if (!subject) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await connectDB();
  const draft = await loadOwned(subject.subjectOwnerUserId, id);
  if (!draft || !profileMatchesSubject(draft.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const result = await tenantRepos(subject.subjectOwnerUserId).visitPreparations.deleteOne({
    _id: id,
    userId: subject.subjectOwnerUserId,
  });
  if (!result.deletedCount) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ deleted: true });
}
