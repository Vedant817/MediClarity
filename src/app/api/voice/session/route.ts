import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { createVoiceCapability, getVoiceWorkerUrl } from "@/lib/voice-auth";
import { randomUUID } from "node:crypto";
import { isVoiceLocale } from "@/config/voice-languages";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { isAiTaskKilled } from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";
import { consentWithdrawn } from "@/lib/consent";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isFeatureEnabled("voice")) return featureDisabledResponse("voice");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Validate the request shape BEFORE charging budget, so a malformed
  // locale never burns a unit (SysDesign delta minor).
  const body = (await request.json().catch(() => ({}))) as { locale?: unknown };
  const locale = body.locale ?? "en-IN";
  if (!isVoiceLocale(locale)) {
    return NextResponse.json({ error: "Unsupported voice language" }, { status: 400 });
  }

  // Same choke point as every other LLM surface (SysDesign final H1):
  // voice runs a provider LLM on PHI, so it obeys the chat kill switch,
  // ai_processing consent (fail-closed on lookup error), the monthly
  // AI budget, and a session rate limit.
  if (isAiTaskKilled("chat")) {
    return NextResponse.json(
      { error: "Voice assistant is temporarily unavailable.", code: "AI_PROVIDER_KILLED" },
      { status: 503 },
    );
  }
  const withdrawn = await consentWithdrawn(userId, "ai_processing").catch(() => true);
  if (withdrawn) {
    return NextResponse.json(
      {
        error: "AI processing is turned off in your privacy settings.",
        code: "AI_CONSENT_WITHDRAWN",
      },
      { status: 403 },
    );
  }
  const limit = rateLimit(`voice:${userId}`, { capacity: 10, refillPerMinute: 10 });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many voice sessions. Please wait a moment.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  try {
    await consumeAiBudget(userId, 1);
  } catch (error) {
    if (error instanceof AiConsentWithdrawnError) {
      return NextResponse.json(
        { error: "AI processing is turned off in your privacy settings.", code: error.code },
        { status: 403 },
      );
    }
    if (error instanceof AiBudgetExceededError) {
      return NextResponse.json(
        { error: "You have reached this month's AI limit.", code: error.code },
        { status: 429 },
      );
    }
    throw error;
  }

  try {
    const sessionId = randomUUID();
    const { token, claims } = createVoiceCapability(userId, sessionId, locale);
    return NextResponse.json(
      {
        sessionId,
        workerUrl: getVoiceWorkerUrl(),
        capabilityToken: token,
        expiresAt: new Date(claims.exp * 1000).toISOString(),
        locale,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ error: "Voice service is unavailable" }, { status: 503 });
  }
}
