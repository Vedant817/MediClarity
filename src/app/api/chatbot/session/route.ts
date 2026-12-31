import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import connectDB from "@/lib/db";
import {
  notQuarantinedFilter,
  resolveSubject,
  subjectMongoFilter,
  SubjectAccessError,
} from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export const runtime = "nodejs";

/**
 * Session recovery for records chat (wave-1 weak-network QA W1-04).
 *
 * The client anchors continuity on a localStorage session id. When that
 * storage is cleared/evicted the server still holds the turns under the
 * old id, but the client minted a fresh one and showed an empty chat —
 * indistinguishable from total history loss. With no stored id the client
 * asks here for the most recent conversation that actually has turns and
 * adopts its session id; history then re-syncs through the normal
 * initialize-session path. An explicit "New chat" stores a fresh id
 * client-side, so this resolve never resurrects a deliberately new chat
 * while the stored id survives.
 */
export async function GET(request?: Request) {
  if (!isFeatureEnabled("recordChat")) return featureDisabledResponse("recordChat");
  const { userId } = await auth();

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    // F01: recovery only ever surfaces threads bound to the resolved
    // subject (deny-by-default for foreign profiles).
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(
        userId,
        request ? new URL(request.url).searchParams.get("profile") : null,
      );
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json(
          { sessionId: null },
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }
      throw error;
    }
    const subjFilter = subjectMongoFilter(subject);
    const baseFilter = {
      userId,
      kind: "records-chat",
      sessionId: { $type: "string" },
      "messages.0": { $exists: true },
    };
    const conversation = await tenantRepos(userId)
      .conversations.findOne(
        subject.vaultEnabled
          ? { $and: [baseFilter, subjFilter, notQuarantinedFilter()] }
          : Object.keys(subjFilter).length > 0
            ? { $and: [baseFilter, subjFilter] }
            : baseFilter,
      )
      .sort({ updatedAt: -1, createdAt: -1 })
      .select({ sessionId: 1 })
      .lean();

    return NextResponse.json(
      { sessionId: conversation?.sessionId ?? null },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ sessionId: null });
  }
}
