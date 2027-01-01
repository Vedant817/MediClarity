import mongoose from "mongoose";
import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import {
  profileMatchesSubject,
  resolveSubject,
  subjectMongoFilter,
  SubjectAccessError,
} from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { formatPrintedLabValue } from "@/lib/lab-display";

const conversationKind = "records-chat";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!isFeatureEnabled("recordChat")) return featureDisabledResponse("recordChat");
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    const {
      sessionId,
      summary,
      ocr,
      profileId: rawProfileId,
    } = body as {
      sessionId?: unknown;
      summary?: unknown;
      ocr?: unknown;
      profileId?: unknown;
    };
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 128) {
      return NextResponse.json({ error: "Missing sessionId" }, { status: 400 });
    }

    await connectDB();
    // F01 thread binding: resolve the subject up front; threads are
    // bound to one subject at creation and can never be resumed
    // under another (mismatch = opaque 404, same as missing).
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(
        userId,
        typeof rawProfileId === "string" ? rawProfileId : null,
      );
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const storageProfileId =
      subject.vaultEnabled && !subject.isSelf ? subject.subjectProfileId : null;
    // Only overwrite context fields the client actually sent: a cached
    // (304) user-data response sends empty strings, and wiping the stored
    // context on every resync would force a full re-upload next time.
    const contextSet: Record<string, string> = {};
    if (typeof summary === "string" && summary)
      contextSet["context.summary"] = summary.slice(0, 200_000);
    if (typeof ocr === "string" && ocr) contextSet["context.ocr"] = ocr.slice(0, 500_000);
    const conversation = await tenantRepos(userId).conversations.findOneAndUpdate(
      { userId, kind: conversationKind, sessionId },
      {
        $set: contextSet,
        $setOnInsert: {
          userId,
          kind: conversationKind,
          sessionId,
          messages: [],
          profileId: storageProfileId,
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
    if (
      !profileMatchesSubject(conversation.profileId ?? null, subject) ||
      (subject.vaultEnabled && conversation.subjectQuarantined === true)
    ) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // The report context is persisted with the Clerk-owned conversation so
    // records chat remains restart-safe without a second data processor.
    const dataStatus =
      typeof summary === "string" && summary.trim()
        ? "context_saved"
        : typeof ocr === "string" && ocr.trim()
          ? "context_saved"
          : "no_data";

    // AI04 restore-time recheck: persisted evidence refs are pointers,
    // not proof. Re-resolve every referenced lab under the caller's
    // identity: deleted rows drop out, and rows corrected since the
    // answer was written are refreshed and marked superseded so the
    // client never presents a stale printed value as current.
    const rawMessages = (conversation.messages ?? []) as Array<Record<string, unknown>>;
    const evidenceLabIds = [
      ...new Set(
        rawMessages.flatMap((m) =>
          Array.isArray(m.evidence)
            ? (m.evidence as Array<{ labId?: unknown }>)
                .map((e) => (typeof e?.labId === "string" ? e.labId : ""))
                .filter((id) => /^[0-9a-fA-F]{24}$/.test(id))
            : [],
        ),
      ),
    ];
    // F01: evidence recheck resolves under the same subject rules as
    // the chat turn that produced it (deny-by-default; grantee reads
    // re-verify against the grantor's subject records).
    const dataOwnerId = subject.subjectOwnerUserId;
    const dataRepos = tenantRepos(dataOwnerId);
    const subjFilter = subjectMongoFilter(subject);
    const subjectScoped = Object.keys(subjFilter).length > 0;

    let liveById = new Map<string, Record<string, unknown>>();
    const correctedIds = new Set<string>();
    if (evidenceLabIds.length > 0) {
      // Labs and their correction counts are independent reads (the
      // aggregate keys off evidenceLabIds directly; ids for labs
      // that did not survive the subject-scoped find are never
      // consulted when messages are rebuilt from liveById).
      const [labs, counts] = await Promise.all([
        dataRepos.labs
          .find(
            subjectScoped
              ? { $and: [{ _id: { $in: evidenceLabIds }, userId: dataOwnerId }, subjFilter] }
              : { _id: { $in: evidenceLabIds }, userId: dataOwnerId },
          )
          .select("value unit confidence original normalization sourceSpan")
          .lean(),
        dataRepos.labCorrections.aggregate<{ _id: unknown; count: number }>([
          {
            $match: {
              // Aggregation pipelines do not cast strings — evidenceLabIds
              // are validated hex strings, labResultId is stored ObjectId.
              labResultId: {
                $in: evidenceLabIds.map((id) => new mongoose.Types.ObjectId(id)),
              },
              userId: dataOwnerId,
              state: { $ne: "pending" },
            },
          },
          { $group: { _id: "$labResultId", count: { $sum: 1 } } },
        ]),
      ]);
      liveById = new Map(
        labs.map((l) => [
          String((l as { _id: unknown })._id),
          l as unknown as Record<string, unknown>,
        ]),
      );
      for (const row of counts) correctedIds.add(String(row._id));
    }
    const messages = rawMessages.map((message) => {
      if (!Array.isArray(message.evidence) || message.evidence.length === 0) return message;
      const evidence: Array<Record<string, unknown>> = [];
      for (const entry of message.evidence as Array<Record<string, unknown>>) {
        const live = typeof entry.labId === "string" ? liveById.get(entry.labId) : undefined;
        if (!live) continue;
        const printed = formatPrintedLabValue(live as never);
        const superseded =
          printed.value !== entry.printedValue || printed.unit !== entry.printedUnit;
        evidence.push({
          ...entry,
          printedValue: printed.value,
          printedUnit: printed.unit,
          corrected: correctedIds.has(String(entry.labId)) || live.confidence === "corrected",
          page:
            typeof (live.sourceSpan as { page?: unknown } | undefined)?.page === "number"
              ? (live.sourceSpan as { page: number }).page
              : null,
          superseded,
        });
      }
      return { ...message, evidence };
    });

    return NextResponse.json({
      status: "Session initialized",
      dataStatus,
      conversationId: conversation._id,
      messages,
    });
  } catch (error) {
    logger.error({ err: error }, "Error initializing session:");
    return NextResponse.json({ error: "Failed to initialize session" }, { status: 500 });
  }
}
