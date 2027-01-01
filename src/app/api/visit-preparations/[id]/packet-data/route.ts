import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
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
 *
 * F01: subject-scoped via ?profile= (deny-by-default). The draft
 * must belong to the resolved subject, and reports belonging to a
 * different subject of the same account are excluded (mixed-scope
 * joins are rejected, disclosed via excludedReportIds). A grantee
 * with an active read grant resolves read-only.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("visitPreparation")) return featureDisabledResponse("visitPreparation");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!OBJECT_ID_RE.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await connectDB();
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"));
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const dataOwnerId = subject.subjectOwnerUserId;
  const draft = await tenantRepos(dataOwnerId)
    .visitPreparations.findOne({ _id: id, userId: dataOwnerId })
    .lean();
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!profileMatchesSubject(draft.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const payload = await buildVisitPacketPayload(dataOwnerId, draft, subject);
  return NextResponse.json({
    visitPreparation: serializeVisitDraft(draft),
    subject: {
      profileId: subject.subjectProfileId,
      isSelf: subject.isSelf,
      viaGrant: subject.viaGrant,
      access: subject.access,
    },
    ...payload,
  });
}
