import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  buildVisitPacketPayload,
  OBJECT_ID_RE,
  serializeVisitDraft,
} from "@/lib/visit-preparation";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/**
 * F03 packet preview data: freshly resolved selected reports,
 * confirmed medicines, and the draft's questions — nothing else.
 * Private draft text (concerns/notes/consultation notes) is
 * structurally absent (see buildVisitPacketPayload), and stale
 * sources are reported so the UI can require a fresh preview.
 */
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("visitPreparation")) return featureDisabledResponse("visitPreparation");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!OBJECT_ID_RE.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await connectDB();
  const draft = await tenantRepos(userId).visitPreparations.findOne({ _id: id, userId }).lean();
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const payload = await buildVisitPacketPayload(userId, draft);
  return NextResponse.json({
    visitPreparation: serializeVisitDraft(draft),
    ...payload,
  });
}
