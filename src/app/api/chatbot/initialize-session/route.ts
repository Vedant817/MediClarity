import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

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
    const { sessionId, summary, ocr } = body as {
      sessionId?: unknown;
      summary?: unknown;
      ocr?: unknown;
    };
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 128) {
      return NextResponse.json({ error: "Missing sessionId" }, { status: 400 });
    }

    await connectDB();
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
        $setOnInsert: { userId, kind: conversationKind, sessionId, messages: [] },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );

    // The report context is persisted with the Clerk-owned conversation so
    // records chat remains restart-safe without a second data processor.
    const dataStatus =
      typeof summary === "string" && summary.trim()
        ? "context_saved"
        : typeof ocr === "string" && ocr.trim()
          ? "context_saved"
          : "no_data";

    return NextResponse.json({
      status: "Session initialized",
      dataStatus,
      conversationId: conversation._id,
      messages: conversation.messages,
    });
  } catch (error) {
    logger.error({ err: error }, "Error initializing session:");
    return NextResponse.json({ error: "Failed to initialize session" }, { status: 500 });
  }
}
