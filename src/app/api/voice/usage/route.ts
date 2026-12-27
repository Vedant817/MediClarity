import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { consumeVoiceServiceNonce, verifyVoiceServiceRequest } from "@/lib/voice-auth";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { endVoiceSession, MAX_SESSION_SECONDS, recordVoiceUsageSeconds } from "@/lib/voice-quota";

export const runtime = "nodejs";

const usageSchema = z
  .object({
    sessionId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
    userId: z.string().min(1).max(160),
    durationSeconds: z
      .number()
      .finite()
      .min(0)
      .max(MAX_SESSION_SECONDS * 2),
    ended: z.boolean(),
  })
  .strict();

export async function POST(request: NextRequest) {
  if (!isFeatureEnabled("voice")) return featureDisabledResponse("voice");
  const rawBody = await request.text();
  const timestamp = request.headers.get("x-voice-timestamp");
  const nonce = request.headers.get("x-voice-nonce");

  let authenticated = false;
  try {
    authenticated = verifyVoiceServiceRequest({
      method: request.method,
      pathname: request.nextUrl.pathname,
      timestamp,
      nonce,
      signature: request.headers.get("x-voice-signature"),
      body: rawBody,
    });
  } catch {
    return NextResponse.json({ error: "Voice service is unavailable" }, { status: 503 });
  }
  if (!authenticated || !nonce) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
  const parsed = usageSchema.safeParse(parsedBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  const { sessionId, userId: ownerUserId, durationSeconds, ended } = parsed.data;

  try {
    await connectDB();
    if (!(await consumeVoiceServiceNonce(nonce))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (ended) {
      const result = await endVoiceSession({
        userId: ownerUserId,
        sessionId,
        durationSeconds,
      });
      return NextResponse.json(
        {
          ok: true,
          sessionId,
          ended: true,
          usedSeconds: result.usedSeconds,
          released: result.released,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const updated = await recordVoiceUsageSeconds({
      userId: ownerUserId,
      sessionId,
      durationSeconds,
    });
    return NextResponse.json(
      { ok: true, sessionId, ended: false, usedSeconds: updated?.usedSeconds ?? null },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ error: "Voice usage recording is unavailable" }, { status: 503 });
  }
}
