import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { getPatientVoiceContext } from "@/lib/patient-context";
import {
  consumeVoiceServiceNonce,
  verifyVoiceCapability,
  verifyVoiceServiceRequest,
} from "@/lib/voice-auth";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { isAiTaskKilled } from "@/lib/llm";
import { consentWithdrawn } from "@/lib/consent";
import { getEntitlements } from "@/lib/entitlements";
import { getVoiceQuotaStatus } from "@/lib/voice-quota";
import { loadVoiceConversationSeed } from "@/lib/voice-conversation-seed";
import { resolveSubject, SubjectAccessError } from "@/lib/subject";
import { fitConversationSeedWithinBudget } from "@/lib/patient-context-compact";

export const runtime = "nodejs";

const requestSchema = z
  .object({
    sessionId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
    capabilityToken: z.string().min(64).max(4096),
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

  let requestBody: unknown;
  try {
    requestBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const parsed = requestSchema.safeParse(requestBody);
  if (!parsed.success) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  let capability;
  try {
    capability = verifyVoiceCapability(parsed.data.capabilityToken);
  } catch {
    return NextResponse.json({ error: "Voice service is unavailable" }, { status: 503 });
  }
  if (!capability || capability.sid !== parsed.data.sessionId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Re-check the kill switch + consent at context-serve time (SysDesign
  // final H1): consent withdrawn or kill switch flipped after the token
  // was minted must stop PHI from reaching the worker.
  if (isAiTaskKilled("chat")) {
    return NextResponse.json({ error: "Voice service is unavailable" }, { status: 503 });
  }
  if (await consentWithdrawn(capability.sub, "ai_processing").catch(() => true)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    await connectDB();
    if (!(await consumeVoiceServiceNonce(nonce))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const entitlements = await getEntitlements(capability.sub);
    const quota = await getVoiceQuotaStatus(capability.sub, entitlements.plan);
    if (quota.remainingSeconds <= 0) {
      return NextResponse.json(
        { error: "Voice quota exceeded", code: "VOICE_QUOTA_EXCEEDED" },
        { status: 429 },
      );
    }
    const maxSeconds =
      typeof capability.maxSec === "number"
        ? Math.min(capability.maxSec, quota.maxSessionSeconds)
        : quota.maxSessionSeconds;
    // F01: the capability claim binds the subject server-side; the
    // context is rebuilt only for that subject of the token owner.
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(capability.sub, capability.profileId ?? null);
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      throw error;
    }
    const baseContext = await getPatientVoiceContext(
      subject.subjectOwnerUserId,
      capability.locale,
      subject,
    );
    // Attach the per-mint conversation resume seed (if the client sent one)
    // to the existing snapshot. Best-effort: any failure serves the plain
    // DB-rebuilt snapshot exactly as before. The worker re-sanitizes the
    // seed and treats it as untrusted data, never instructions. The seed is
    // byte-fitted against the worker's 64 KiB response cap first: its char
    // caps alone can exceed the headroom left by the 56 KiB-compacted base
    // context when turns carry multibyte text.
    const conversationSeed = await loadVoiceConversationSeed(
      capability.sid,
      capability.sub,
      capability.profileId === undefined ? undefined : (capability.profileId ?? null),
    ).catch(() => undefined);
    const fittedSeed = fitConversationSeedWithinBudget(baseContext, conversationSeed);
    const patientContext = fittedSeed
      ? { ...baseContext, conversationSeed: fittedSeed }
      : baseContext;
    return NextResponse.json(
      {
        sessionId: capability.sid,
        patientContext,
        limits: {
          maxSeconds,
          idleTimeoutSeconds: quota.idleTimeoutSeconds,
          remainingSeconds: quota.remainingSeconds,
        },
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch {
    return NextResponse.json({ error: "Voice context is unavailable" }, { status: 503 });
  }
}
