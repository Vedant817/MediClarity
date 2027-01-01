import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  normalizeQuestions,
  serializeVisitDraft,
  snapshotPacketVersions,
  validateVisitSelection,
  OBJECT_ID_RE,
} from "@/lib/visit-preparation";
import { calendarDay } from "@/lib/report-date";
import {
  profileMatchesSubject,
  resolveSubject,
  subjectMongoFilter,
  SubjectAccessError,
} from "@/lib/subject";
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

const createSchema = z
  .object({
    appointmentId: z
      .string()
      .trim()
      .refine((v) => OBJECT_ID_RE.test(v), { message: "invalid appointment id" })
      .nullable()
      .optional(),
    // F01: subject profile this draft prepares for. Validated
    // server-side against the caller's own profiles (write path:
    // grantees can never create drafts for a granted subject).
    profileId: z.string().trim().max(64).nullable().optional(),
    title: z.string().trim().max(120).optional(),
    visitDate: dayString.nullable().optional(),
    reportIds: z.array(z.string()).max(20).optional(),
    concerns: z.string().trim().max(1000).optional(),
    notes: z.string().trim().max(4000).optional(),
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
  })
  .strict();

function gated() {
  return isFeatureEnabled("visitPreparation") ? null : featureDisabledResponse("visitPreparation");
}

/** F03+F01: drafts for the resolved subject, newest first (grantee read-only list). */
export async function GET(request?: Request) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(
      userId,
      request ? new URL(request.url).searchParams.get("profile") : null,
    );
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const subjFilter = subjectMongoFilter(subject);
  const drafts = await tenantRepos(subject.subjectOwnerUserId)
    .visitPreparations.find(
      Object.keys(subjFilter).length > 0
        ? { $and: [{ userId: subject.subjectOwnerUserId }, subjFilter] }
        : { userId: subject.subjectOwnerUserId },
    )
    .sort({ updatedAt: -1 })
    .limit(50)
    .lean();
  return NextResponse.json({
    visitPreparations: drafts.map(serializeVisitDraft),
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

/** F03: create a private draft. Selection is ownership-validated here. */
export async function POST(request: Request) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid visit preparation", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const questions = normalizeQuestions(parsed.data.questions ?? []);
  if (!questions) {
    return NextResponse.json(
      { error: "Invalid questions", code: "QUESTIONS_INVALID" },
      { status: 400 },
    );
  }
  await connectDB();
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, parsed.data.profileId ?? null, { forWrite: true });
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const selection = await validateVisitSelection(subject.subjectOwnerUserId, {
    appointmentId: parsed.data.appointmentId ?? null,
    reportIds: parsed.data.reportIds ?? [],
  });
  if (!selection.ok) {
    return NextResponse.json({ error: selection.error, code: selection.code }, { status: 400 });
  }
  // F01: every selected report must belong to the resolved subject.
  if (selection.reports.some((r) => !profileMatchesSubject(r.profileId ?? null, subject))) {
    return NextResponse.json(
      { error: "Selected reports could not be found", code: "SELECTION_INVALID" },
      { status: 400 },
    );
  }
  const created = await tenantRepos(userId).visitPreparations.create({
    userId,
    profileId: subject.vaultEnabled ? subject.subjectProfileId : null,
    appointmentId: parsed.data.appointmentId ?? null,
    title: parsed.data.title ?? "",
    visitDate: parsed.data.visitDate ?? null,
    reportIds: [...new Set(parsed.data.reportIds ?? [])],
    concerns: parsed.data.concerns ?? "",
    notes: parsed.data.notes ?? "",
    questions,
    ...(parsed.data.followUp ? { followUp: parsed.data.followUp } : {}),
    packetVersions: snapshotPacketVersions(selection.reports),
    status: "draft",
  });
  return NextResponse.json({ visitPreparation: serializeVisitDraft(created) }, { status: 201 });
}
