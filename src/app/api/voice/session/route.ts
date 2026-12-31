import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createVoiceCapability, getVoiceWorkerUrl } from "@/lib/voice-auth";
import { randomUUID } from "node:crypto";
import { isVoiceLocale } from "@/config/voice-languages";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { isAiTaskKilled } from "@/lib/llm";
import {
  AiBudgetExceededError,
  AiConsentWithdrawnError,
  consumeAiBudget,
  refundAiBudget,
} from "@/lib/ai-budget";
import { consentWithdrawn } from "@/lib/consent";
import { rateLimit } from "@/lib/rate-limit";
import { getEntitlements } from "@/lib/entitlements";
import {
  assertAndStartVoiceSession,
  endVoiceSession,
  getVoiceQuotaStatus,
  VOICE_MONTHLY_MINUTES_CAP,
  VoiceQuotaExceededError,
  VoiceSessionActiveError,
} from "@/lib/voice-quota";
import { sanitizeRecentTurns, storeVoiceConversationSeed } from "@/lib/voice-conversation-seed";
import { resolveSubject, SubjectAccessError } from "@/lib/subject";

export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const releaseSessionSchema = z
  .object({
    sessionId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  })
  .strict();

function jsonNoStore(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  const headers = new Headers(extraHeaders);
  headers.set("Cache-Control", NO_STORE_HEADERS["Cache-Control"]);
  return NextResponse.json(body, { status, headers });
}

/**
 * Read-only voice readiness and quota status endpoint. Safe to call from
 * mobile/web UIs without minting a session lease or charging AI budget.
 */
export async function GET() {
  if (!isFeatureEnabled("voice")) return featureDisabledResponse("voice");
  const { userId } = await auth();
  if (!userId) return jsonNoStore({ error: "Unauthorized" }, 401);

  if (isAiTaskKilled("chat")) {
    return jsonNoStore(
      {
        available: false,
        reason: "AI_PROVIDER_KILLED",
        error: "Voice assistant is temporarily unavailable.",
      },
      503,
    );
  }
  const withdrawn = await consentWithdrawn(userId, "ai_processing").catch(() => true);
  if (withdrawn) {
    return jsonNoStore(
      {
        available: false,
        reason: "AI_CONSENT_WITHDRAWN",
        error: "AI processing is turned off in your privacy settings.",
      },
      403,
    );
  }
  try {
    const entitlements = await getEntitlements(userId);
    const quota = await getVoiceQuotaStatus(userId, entitlements.plan);
    let workerConfigured = false;
    try {
      workerConfigured = Boolean(getVoiceWorkerUrl());
    } catch {
      workerConfigured = false;
    }
    return jsonNoStore({
      available: quota.remainingSeconds > 0 && workerConfigured,
      plan: entitlements.plan,
      remainingMinutes: quota.remainingMinutes,
      remainingSeconds: quota.remainingSeconds,
      limitMinutes: VOICE_MONTHLY_MINUTES_CAP[entitlements.plan],
      maxSeconds: quota.maxSessionSeconds,
      idleTimeoutSeconds: quota.idleTimeoutSeconds,
      workerConfigured,
    });
  } catch {
    return jsonNoStore({ available: false, error: "Could not check voice availability." }, 503);
  }
}

export async function POST(request: Request) {
  if (!isFeatureEnabled("voice")) return featureDisabledResponse("voice");
  const { userId } = await auth();
  if (!userId) return jsonNoStore({ error: "Unauthorized" }, 401);

  // Validate the request shape BEFORE charging budget, so a malformed
  // locale never burns a unit (SysDesign delta minor).
  const body = (await request.json().catch(() => ({}))) as {
    locale?: unknown;
    replaceSessionId?: unknown;
    recentTurns?: unknown;
    profileId?: unknown;
  };
  const locale = body.locale ?? "en-IN";
  if (!isVoiceLocale(locale)) {
    return jsonNoStore({ error: "Unsupported voice language" }, 400);
  }

  // F01: a voice mint creates a session + seed (a write), so it
  // resolves as forWrite — read grantees can never mint for another
  // subject. Denied before lease or budget spend, opaque 404.
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(
      userId,
      typeof body.profileId === "string" ? body.profileId : null,
      { forWrite: true },
    );
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return jsonNoStore({ error: "Not found" }, 404);
    }
    throw error;
  }
  const claimProfileId = subject.vaultEnabled && !subject.isSelf ? subject.subjectProfileId : null;

  // Optional conversation resume seed: the client's last spoken turns, sent
  // only on a fresh mint after a drop so the worker does not restart blank.
  // Fail-safe — an absent/invalid/hostile shape sanitizes to undefined and
  // must never fail the mint; the worker re-sanitizes on read regardless.
  const recentTurns = sanitizeRecentTurns(body.recentTurns);

  // Same choke point as every other LLM surface (SysDesign final H1):
  // voice runs a provider LLM on PHI, so it obeys the chat kill switch,
  // ai_processing consent (fail-closed on lookup error), the monthly
  // AI budget, and a session rate limit.
  if (isAiTaskKilled("chat")) {
    return jsonNoStore(
      { error: "Voice assistant is temporarily unavailable.", code: "AI_PROVIDER_KILLED" },
      503,
    );
  }
  const withdrawn = await consentWithdrawn(userId, "ai_processing").catch(() => true);
  if (withdrawn) {
    return jsonNoStore(
      {
        error: "AI processing is turned off in your privacy settings.",
        code: "AI_CONSENT_WITHDRAWN",
      },
      403,
    );
  }
  const limit = rateLimit(`voice:${userId}`, { capacity: 10, refillPerMinute: 10 });
  if (!limit.ok) {
    return jsonNoStore(
      { error: "Too many voice sessions. Please wait a moment.", code: "RATE_LIMITED" },
      429,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  const entitlements = await getEntitlements(userId);
  // Allow a reconnect/retry to explicitly replace this same user's prior session lease.
  if (
    typeof body.replaceSessionId === "string" &&
    /^[A-Za-z0-9_-]{16,128}$/.test(body.replaceSessionId)
  ) {
    await endVoiceSession({ userId, sessionId: body.replaceSessionId }).catch(() => {});
  }
  const sessionId = randomUUID();
  let lease;
  try {
    lease = await assertAndStartVoiceSession({
      userId,
      plan: entitlements.plan,
      sessionId,
    });
  } catch (error) {
    if (error instanceof VoiceQuotaExceededError) {
      return jsonNoStore(
        {
          error: "You have reached this month's voice limit.",
          code: error.code,
          remainingMinutes: 0,
          limitMinutes: VOICE_MONTHLY_MINUTES_CAP[entitlements.plan],
        },
        429,
      );
    }
    if (error instanceof VoiceSessionActiveError) {
      return jsonNoStore(
        {
          error: "A voice session is already active.",
          code: error.code,
        },
        409,
      );
    }
    throw error;
  }

  try {
    await consumeAiBudget(userId, 1, { skipConsentCheck: true });
  } catch (error) {
    await endVoiceSession({ userId, sessionId }).catch(() => {});
    if (error instanceof AiConsentWithdrawnError) {
      return jsonNoStore(
        { error: "AI processing is turned off in your privacy settings.", code: error.code },
        403,
      );
    }
    if (error instanceof AiBudgetExceededError) {
      return jsonNoStore(
        { error: "You have reached this month's AI limit.", code: error.code },
        429,
      );
    }
    throw error;
  }

  try {
    const { token, claims } = createVoiceCapability(userId, sessionId, locale, {
      maxSec: lease.maxSessionSeconds,
      profileId: claimProfileId,
    });
    if (recentTurns) {
      // Best-effort only: persisted under this sessionId so the worker's
      // context fetch (which happens after the client connects) can attach
      // it to the snapshot. A store failure never fails the mint.
      try {
        await storeVoiceConversationSeed({
          sessionId,
          userId,
          turns: recentTurns,
          profileId: claimProfileId,
        });
      } catch {
        // Seed is best-effort resume context; minting continues without it.
      }
    }
    return jsonNoStore({
      sessionId,
      workerUrl: getVoiceWorkerUrl(),
      capabilityToken: token,
      expiresAt: new Date(claims.exp * 1000).toISOString(),
      locale,
      plan: entitlements.plan,
      maxSeconds: lease.maxSessionSeconds,
      idleTimeoutSeconds: lease.idleTimeoutSeconds,
      remainingMinutes: lease.remainingMinutes,
      remainingSeconds: lease.remainingSeconds,
    });
  } catch {
    await refundAiBudget(userId, 1);
    await endVoiceSession({ userId, sessionId }).catch(() => {});
    return jsonNoStore({ error: "Voice service is unavailable" }, 503);
  }
}

/**
 * Releases the signed-in user's active voice session lease immediately on
 * hangup or tab close so reconnecting does not wait for the lease grace window.
 */
export async function DELETE(request: Request) {
  if (!isFeatureEnabled("voice")) return featureDisabledResponse("voice");
  const { userId } = await auth();
  if (!userId) return jsonNoStore({ error: "Unauthorized" }, 401);

  const rawBody = await request.json().catch(() => null);
  const parsed = releaseSessionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid sessionId" }, 400);
  }

  try {
    const result = await endVoiceSession({
      userId,
      sessionId: parsed.data.sessionId,
    });
    return jsonNoStore({ ok: true, released: result.released });
  } catch {
    return jsonNoStore({ error: "Could not release voice session" }, 503);
  }
}
