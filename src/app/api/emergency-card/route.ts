import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { buildEmergencyCardView } from "@/lib/emergency-card";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  notQuarantinedFilter,
  resolveSubject,
  subjectMongoFilter,
  SubjectAccessError,
} from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

function gated() {
  return isFeatureEnabled("emergencyCard") ? null : featureDisabledResponse("emergencyCard");
}

const contactSchema = z
  .object({
    name: z.string().trim().max(200).optional(),
    relationship: z.string().trim().max(100).optional(),
    phonePrintedText: z.string().trim().max(50).optional(),
  })
  .strict();

const putSchema = z
  .object({
    allergies: z
      .array(z.object({ printedText: z.string().trim().min(1).max(300) }).strict())
      .max(100)
      .default([]),
    emergencyContact: contactSchema.nullable().optional(),
    clinicianContact: contactSchema.nullable().optional(),
    notesPrintedText: z.string().trim().max(1000).nullable().optional(),
    confirm: z.literal(true),
  })
  .strict();

async function resolveCardSubject(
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

async function loadCard(subject: Awaited<ReturnType<typeof resolveSubject>>) {
  const subjFilter = subjectMongoFilter(subject);
  return tenantRepos(subject.subjectOwnerUserId)
    .emergencyCards.findOne(
      Object.keys(subjFilter).length > 0
        ? { $and: [{ userId: subject.subjectOwnerUserId }, subjFilter] }
        : { userId: subject.subjectOwnerUserId },
    )
    .lean();
}

async function derivedMedications(subject: Awaited<ReturnType<typeof resolveSubject>>) {
  const subjFilter = subjectMongoFilter(subject);
  return tenantRepos(subject.subjectOwnerUserId)
    .medications.find({
      userId: subject.subjectOwnerUserId,
      status: "active",
      ...(Object.keys(subjFilter).length > 0
        ? {
            $and: [
              { userId: subject.subjectOwnerUserId, status: "active" },
              subjFilter,
              notQuarantinedFilter(),
            ],
          }
        : {}),
    })
    .select("name dose frequency confirmedAt updatedAt createdAt")
    .sort({ name: 1 })
    .limit(100)
    .lean();
}

/**
 * F09 data contract (ADR-0051): read the owner-confirmed card for
 * the resolved subject with live-derived confirmed medications,
 * staleness and unknowns. Card creation is owner-write only.
 */
export async function GET(request: Request) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const subject = await resolveCardSubject(request, userId, false);
  if (!subject) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const card = await loadCard(subject);
  if (!card) {
    return NextResponse.json({ error: "Card not found", code: "CARD_NOT_FOUND" }, { status: 404 });
  }
  const medications = await derivedMedications(subject);
  return NextResponse.json({ card: buildEmergencyCardView(card, medications) });
}

/** Create/update + confirm the card (explicit confirmation required). */
export async function PUT(request: Request) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid emergency card", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  await connectDB();
  const subject = await resolveCardSubject(request, userId, true);
  if (!subject) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const storageProfileId =
    subject.vaultEnabled && !subject.isSelf ? subject.subjectProfileId : null;
  const now = new Date();
  const card = await tenantRepos(subject.subjectOwnerUserId).emergencyCards.findOneAndUpdate(
    { userId: subject.subjectOwnerUserId, profileId: storageProfileId },
    {
      $set: {
        userId: subject.subjectOwnerUserId,
        profileId: storageProfileId,
        allergies: parsed.data.allergies.map((a) => ({
          printedText: a.printedText,
          confirmedAt: now,
        })),
        emergencyContact: parsed.data.emergencyContact ?? undefined,
        clinicianContact: parsed.data.clinicianContact ?? undefined,
        notesPrintedText: parsed.data.notesPrintedText ?? null,
        confirmedAt: now,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  const medications = await derivedMedications(subject);
  return NextResponse.json({ card: buildEmergencyCardView(card, medications) });
}
