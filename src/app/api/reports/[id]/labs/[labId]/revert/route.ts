import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { resolveSubject, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";
import { PATCH } from "../route";

export const runtime = "nodejs";

/**
 * C04 revert: appends a NEW correction restoring the target
 * correction's `before` snapshot (value/unit/test as displayed at edit
 * time). History stays append-only — a revert is a revision, never a
 * rewrite. Delegates to the correction PATCH so normalization,
 * operation-key replay and version checks apply identically.
 */
const revertSchema = z
  .object({
    correctionId: z.string().regex(/^[0-9a-fA-F]{24}$/),
    operationKey: z.string().trim().min(8).max(128),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();

type Ctx = { params: Promise<{ id: string; labId: string }> };

export async function POST(request: Request, context: Ctx) {
  try {
    const { userId: callerId } = await auth();
    if (!callerId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const parsed = revertSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid revert", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    await connectDB();
    // F01: revert is a write and delegates to the subject-scoped PATCH
    // (the ?profile= param rides along on the delegated request URL).
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(callerId, new URL(request.url).searchParams.get("profile"), {
        forWrite: true,
      });
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const { id, labId } = await context.params;
    const correction = await tenantRepos(subject.subjectOwnerUserId)
      .labCorrections.findOne({
        _id: parsed.data.correctionId,
        userId: subject.subjectOwnerUserId,
        reportId: id,
        labResultId: labId,
      })
      .lean();
    // Pending rows are not yet real edits; reverting one would race its
    // own commit. Legacy rows without a state read as committed.
    if (!correction || correction.state === "pending") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const before = correction.before;
    const body: Record<string, unknown> = {
      value: before.value,
      operationKey: parsed.data.operationKey,
    };
    if (before.unit) body.unit = before.unit;
    if (before.test) body.test = before.test;
    if (parsed.data.expectedVersion !== undefined) {
      body.expectedVersion = parsed.data.expectedVersion;
    }
    const inner = new Request(request.url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return PATCH(inner, context);
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
