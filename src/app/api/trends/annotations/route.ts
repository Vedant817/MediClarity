import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { tenantRepos } from "@/server/repositories";
import { calendarDay } from "@/lib/report-date";
import {
  notQuarantinedFilter,
  resolveSubject,
  subjectMongoFilter,
  SubjectAccessError,
} from "@/lib/subject";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

const createSchema = z
  .object({
    seriesKey: z.string().trim().min(1).max(200),
    day: z
      .string()
      .trim()
      .refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && calendarDay(v) === v, {
        message: "day must be a real YYYY-MM-DD date",
      }),
    text: z.string().trim().min(1).max(280),
    // F01: subject profile this annotation belongs to (write-resolved).
    profileId: z.string().trim().max(64).optional(),
  })
  .strict();

/** T07: the caller's own annotations for one series (newest day first). */
export async function GET(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const seriesKey = new URL(request.url).searchParams.get("seriesKey")?.trim();
  if (!seriesKey) {
    return NextResponse.json(
      { error: "seriesKey is required", code: "MISSING_SERIES_KEY" },
      { status: 400 },
    );
  }
  await connectDB();
  // F01: annotations are subject-scoped and quarantined rows stay
  // hidden until the owner assigns them.
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"));
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const subjFilter = subjectMongoFilter(subject);
  const annotations = await tenantRepos(subject.subjectOwnerUserId)
    .trendAnnotations.find(
      subject.vaultEnabled
        ? {
            $and: [
              { userId: subject.subjectOwnerUserId, seriesKey },
              subjFilter,
              notQuarantinedFilter(),
            ],
          }
        : { userId, seriesKey },
    )
    .sort({ day: -1, createdAt: -1 })
    .lean();
  return NextResponse.json({
    annotations: annotations.map((a) => ({
      id: String(a._id),
      seriesKey: a.seriesKey,
      day: a.day,
      text: a.text,
      createdAt: a.createdAt ? new Date(a.createdAt).toISOString() : null,
    })),
  });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid annotation", details: parsed.error.flatten() },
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
  const created = await tenantRepos(subject.subjectOwnerUserId).trendAnnotations.create({
    userId: subject.subjectOwnerUserId,
    profileId: subject.vaultEnabled ? subject.subjectProfileId : null,
    seriesKey: parsed.data.seriesKey,
    day: parsed.data.day,
    text: parsed.data.text,
  });
  return NextResponse.json({ id: String(created._id) }, { status: 201 });
}

export async function DELETE(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!OBJECT_ID.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  const result = await tenantRepos(userId).trendAnnotations.deleteOne({ _id: id, userId });
  if (!result.deletedCount) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
