import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { listSubjectQuarantine, scanSubjectQuarantine } from "@/lib/subject-quarantine";

export const runtime = "nodejs";

function gated() {
  return isFeatureEnabled("familyVault") ? null : featureDisabledResponse("familyVault");
}

/** F01 quarantine list for the caller's own account (owner privacy action). */
export async function GET() {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const quarantine = await listSubjectQuarantine(userId);
  return NextResponse.json({ quarantine });
}

/** Run the ambiguity scan: marks unprovable legacy records quarantined. Idempotent. */
export async function POST() {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const scan = await scanSubjectQuarantine(userId);
  return NextResponse.json({ scan });
}
