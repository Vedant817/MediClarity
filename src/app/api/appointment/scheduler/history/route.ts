import { logger } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { retireConsumedProposalMessages } from "@/lib/scheduler-context";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

export async function GET(req: NextRequest) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  const { userId } = await auth();
  const { searchParams } = new URL(req.url);
  const conversationId = searchParams.get("conversationId");

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (conversationId && !OBJECT_ID_RE.test(conversationId)) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  await connectDB();

  try {
    let conversation;

    if (conversationId) {
      // Fetch specific conversation
      conversation = await tenantRepos(userId).conversations.findOne({
        _id: conversationId,
        userId,
        kind: "appointment",
      });
    } else {
      // Fetch latest conversation for user
      conversation = await tenantRepos(userId)
        .conversations.findOne({ userId, kind: "appointment" })
        .sort({
          updatedAt: -1,
        });
    }

    if (!conversation) {
      return NextResponse.json({ messages: [], scheduledAppointments: [] });
    }

    const scheduledAppointments = await tenantRepos(userId)
      .appointments.find({ patientId: userId, status: "scheduled" })
      .select({ providerId: 1, date: 1, time: 1 })
      .lean<Array<{ _id: unknown; providerId: string; date: string; time: string }>>();

    const messages = retireConsumedProposalMessages(
      conversation.messages,
      conversation.consumedProposal,
    );

    return NextResponse.json({
      conversationId: conversation._id,
      messages,
      consumedProposal: conversation.consumedProposal ?? null,
      scheduledAppointments,
    });
  } catch (error) {
    logger.error({ err: error }, "Error fetching conversation:");
    return NextResponse.json({ error: "Failed to fetch conversation" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const conversationId = new URL(req.url).searchParams.get("conversationId");
  if (!conversationId)
    return NextResponse.json({ error: "conversationId is required" }, { status: 400 });
  if (!OBJECT_ID_RE.test(conversationId))
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  await connectDB();
  const deleted = await tenantRepos(userId).conversations.deleteOne({
    _id: conversationId,
    userId,
    kind: "appointment",
  });
  if (!deleted.deletedCount)
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  return NextResponse.json({ success: true });
}

export async function POST(req: NextRequest) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rawBody = await req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const body = rawBody as {
    conversationId?: unknown;
    kind?: unknown;
    providerId?: unknown;
    date?: unknown;
    time?: unknown;
    summary?: unknown;
  };
  if (
    typeof body.conversationId !== "string" ||
    typeof body.summary !== "string" ||
    !body.summary.trim() ||
    typeof body.providerId !== "string" ||
    !body.providerId ||
    typeof body.date !== "string" ||
    !body.date ||
    typeof body.time !== "string" ||
    !body.time
  ) {
    return NextResponse.json({ error: "A completed booking summary is required" }, { status: 400 });
  }
  if (!OBJECT_ID_RE.test(body.conversationId)) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  await connectDB();
  const conversation = await tenantRepos(userId).conversations.findOne({
    _id: body.conversationId,
    userId,
    kind: "appointment",
  });
  if (!conversation) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });

  const summary = body.summary.trim();
  conversation.messages = retireConsumedProposalMessages(conversation.messages, {
    providerId: body.providerId,
    date: body.date,
    time: body.time,
    summary,
  }) as typeof conversation.messages;
  conversation.consumedProposal = {
    kind: body.kind === "reschedule" ? "reschedule" : "booking",
    providerId: body.providerId,
    date: body.date,
    time: body.time,
    summary,
    consumedAt: new Date(),
  };
  await conversation.save();

  return NextResponse.json({
    success: true,
    conversationId: conversation._id,
    messages: conversation.messages,
    consumedProposal: conversation.consumedProposal,
  });
}
