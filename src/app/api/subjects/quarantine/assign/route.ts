import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit-log";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { assignQuarantinedRecord } from "@/lib/subject-quarantine";

export const runtime = "nodejs";

const assignSchema = z
  .object({
    kind: z.enum(["annotation", "medication", "conversation"]),
    id: z.string().regex(/^[0-9a-fA-F]{24}$/),
    profileId: z.string().trim().min(1).max(64),
  })
  .strict();

/**
 * F01 quarantine assignment (owner only): binds one unprovable
 * legacy record to an owned profile ("self" or a profile id) and
 * clears its quarantine. Unknown records and foreign profiles are
 * the same opaque 404.
 */
export async function POST(request: Request) {
  if (!isFeatureEnabled("familyVault")) return featureDisabledResponse("familyVault");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = assignSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid assignment", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  await connectDB();
  const result = await assignQuarantinedRecord(
    userId,
    parsed.data.kind,
    parsed.data.id,
    parsed.data.profileId,
  );
  if (!result.ok) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await appendAuditEvent({
    scope: userId,
    actorId: userId,
    action: "subject_quarantine_assigned",
    resourceType: "quarantineAssignment",
    resourceId: String(parsed.data.id),
    metadata: { kind: result.kind, profileId: result.profileId },
  }).catch(() => undefined);
  return NextResponse.json({ assigned: result });
}
