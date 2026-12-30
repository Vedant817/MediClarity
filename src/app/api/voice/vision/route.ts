import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { z } from "zod";
import { isDiagnosisSeeking } from "@/lib/chat-safety";
import { aiDisclaimer } from "@/lib/disclaimers";
import { assertAllowedGatewayUrl, serverEnv } from "@/lib/env";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { fixturesEnabled } from "@/lib/fixtures";
import { AiProviderKilledError, isAiTaskKilled } from "@/lib/llm";
import {
  AiBudgetExceededError,
  AiConsentWithdrawnError,
  consumeAiBudget,
  refundAiBudget,
} from "@/lib/ai-budget";
import { consentWithdrawn } from "@/lib/consent";
import { logger } from "@/lib/logger";
import { getPatientVoiceContext } from "@/lib/patient-context";
import { compactVoiceContext } from "@/lib/patient-context-compact";
import { rateLimit } from "@/lib/rate-limit";
import { isVoiceLocale } from "@/config/voice-languages";
import {
  buildVisionSystemPrompt,
  DEFAULT_GROQ_VISION_MODEL,
  EMERGENCY_REPLY_VISION,
  hasValidVisionImageMagic,
  isConversationReferencingVisionUtterance,
  isEmergencyVisionUtterance,
  MAX_VISION_BASE64_CHARS,
  MAX_VISION_IMAGE_BYTES,
  sanitizeVisionAnswer,
  VISION_DIAGNOSIS_REFUSAL,
} from "@/lib/voice-vision";
import {
  createEgressScrubSession,
  restoreFromEgressSession,
  scrubForExternalApi,
} from "@/server/security/egress-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store, private" } as const;
const MAX_VISION_BODY_BYTES = MAX_VISION_BASE64_CHARS + 64 * 1024;
const MIN_VISION_DIMENSION_PX = 32;

async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const declaredLen = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return null;
  }
  if (!request.body) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(new ArrayBuffer(totalBytes));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const historyTurnSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string().trim().min(1).max(600),
  })
  .strict();

const requestSchema = z
  .object({
    // Generous cap so safety guards below always see the FULL utterance
    // (an emergency symptom at the tail must never be truncated away);
    // only the LLM-bound copy is sliced to 1,000 chars further down.
    question: z.string().trim().min(1).max(4_000),
    imageBase64: z.string().max(MAX_VISION_BASE64_CHARS).optional(),
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
    locale: z.string().trim().max(16).optional(),
    history: z.array(historyTurnSchema).max(8).optional(),
  })
  .strict();

function jsonNoStore(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  const headers = new Headers(extraHeaders);
  headers.set("Cache-Control", NO_STORE["Cache-Control"]);
  return NextResponse.json(body, { status, headers });
}

function stripDataUriPrefix(raw: string): string {
  const idx = raw.indexOf(";base64,");
  if (raw.startsWith("data:") && idx !== -1) return raw.slice(idx + 8);
  return raw;
}

async function sanitizeCameraFrame(
  base64Raw: string,
): Promise<{ dataUrl: string; bytesOut: number }> {
  const cleanB64 = stripDataUriPrefix(base64Raw.trim());
  const rawBytes = Buffer.from(cleanB64, "base64");
  if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_VISION_IMAGE_BYTES) {
    throw new Error("INVALID_IMAGE_SIZE");
  }
  const detected = hasValidVisionImageMagic(new Uint8Array(rawBytes));
  if (!detected) {
    throw new Error("INVALID_IMAGE_MAGIC");
  }
  // Re-encode and downscale to <=768px JPEG: strips 100% of EXIF/GPS/XMP metadata (N5).
  // Cap decoded pixel dimensions to prevent decompression-bomb OOMs in serverless RAM.
  const sharpOpts = {
    limitInputPixels: 25_000_000,
    pages: 1,
    sequentialRead: true,
  } as const;
  const metadata = await sharp(rawBytes, sharpOpts).metadata();
  if (
    !metadata.width ||
    !metadata.height ||
    metadata.width < MIN_VISION_DIMENSION_PX ||
    metadata.height < MIN_VISION_DIMENSION_PX
  ) {
    throw new Error("INVALID_IMAGE_DIMENSIONS");
  }
  const { data: sanitized, info } = await sharp(rawBytes, sharpOpts)
    .rotate()
    .resize(768, 768, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 75 })
    .toBuffer({ resolveWithObject: true });
  if (info.width < MIN_VISION_DIMENSION_PX || info.height < MIN_VISION_DIMENSION_PX) {
    throw new Error("INVALID_IMAGE_DIMENSIONS");
  }
  return {
    dataUrl: `data:image/jpeg;base64,${sanitized.toString("base64")}`,
    bytesOut: sanitized.byteLength,
  };
}

function resolveVisionEndpoint(): {
  url: string;
  apiKey?: string;
  model: string;
  provider: "groq" | "gateway";
} {
  const provider = (serverEnv.AI_PROVIDER || "gateway").trim().toLowerCase();
  if (provider === "groq") {
    if (serverEnv.NODE_ENV === "production") {
      if (!serverEnv.ALLOW_HOSTED_PHI_LLM || !serverEnv.PRE_RELEASE_ALLOW_HOSTED_LLM) {
        throw new Error("HOSTED_VISION_REFUSED");
      }
    } else if (!serverEnv.ALLOW_HOSTED_PHI_LLM) {
      throw new Error("HOSTED_VISION_REFUSED");
    }
    const apiKey = serverEnv.GROQ_API_KEY?.trim();
    if (!apiKey) throw new Error("GROQ_KEY_MISSING");
    return {
      url: "https://api.groq.com/openai/v1/chat/completions",
      apiKey,
      model: serverEnv.GROQ_VISION_MODEL?.trim() || DEFAULT_GROQ_VISION_MODEL,
      provider: "groq",
    };
  }

  if (provider === "gateway") {
    const baseLabel = serverEnv.LLM_GATEWAY_BASE_URL?.trim()
      ? "LLM_GATEWAY_BASE_URL"
      : "VLLM_BASE_URL";
    const baseUrl = (
      serverEnv.LLM_GATEWAY_BASE_URL?.trim() ||
      serverEnv.VLLM_BASE_URL?.trim() ||
      (serverEnv.NODE_ENV !== "production" ? "http://127.0.0.1:8000" : "")
    ).replace(/\/+$/, "");
    if (!baseUrl) throw new Error("GATEWAY_MISSING");
    assertAllowedGatewayUrl(baseUrl, serverEnv.NODE_ENV, baseLabel);
    const normalizedBase = baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
    const model = serverEnv.LLM_GATEWAY_VISION_MODEL?.trim() || serverEnv.LLM_GATEWAY_MODEL?.trim();
    if (!model) throw new Error("GATEWAY_MODEL_MISSING");
    return {
      url: `${normalizedBase}/v1/chat/completions`,
      apiKey: serverEnv.LLM_GATEWAY_API_KEY?.trim() || undefined,
      model,
      provider: "gateway",
    };
  }

  throw new Error("UNSUPPORTED_PROVIDER");
}

/**
 * Ephemeral turn-synchronized live camera + voice endpoint (ADR-0050).
 * - Frames exist strictly in request RAM (EXIF stripped, resized <=768px, never persisted/logged).
 * - Emergency intercept runs before consent/budget/model calls (N11 / F-SU-52).
 * - Every reply passes deterministic diagnosis/reassurance/dosing/disclaimer safety checks (N1/N4).
 */
export async function POST(request: Request) {
  if (!isFeatureEnabled("voice") || !isFeatureEnabled("voiceVision")) {
    return featureDisabledResponse("voiceVision");
  }
  const { userId } = await auth();
  if (!userId) return jsonNoStore({ error: "Unauthorized" }, 401);

  let rawBody: Uint8Array | null;
  try {
    rawBody = await readBodyWithLimit(request, MAX_VISION_BODY_BYTES);
  } catch {
    return jsonNoStore({ error: "Could not read request body." }, 400);
  }
  if (rawBody === null) {
    return jsonNoStore(
      { error: "Live camera request payload is too large.", code: "PAYLOAD_TOO_LARGE" },
      413,
    );
  }
  let jsonBody: unknown = null;
  try {
    jsonBody = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    jsonBody = null;
  }
  const parsed = requestSchema.safeParse(jsonBody);
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid live camera question payload." }, 400);
  }

  const { question, imageBase64, history = [] } = parsed.data;
  // Guards above/below run on the full question; only the LLM-bound copy
  // is capped, so truncation can never hide a symptom from the checks.
  const llmQuestion = question.slice(0, 1_000);
  const locale =
    parsed.data.locale && isVoiceLocale(parsed.data.locale) ? parsed.data.locale : "en-IN";

  // 1. Deterministic emergency intercept BEFORE rate limit/consent/budget/LLM (N11).
  if (isEmergencyVisionUtterance(question)) {
    return jsonNoStore({
      reply: EMERGENCY_REPLY_VISION,
      emergency: true,
      refusedDiagnosis: false,
      dosingGuard: false,
      disclaimer: aiDisclaimer("voice"),
      hasImage: Boolean(imageBase64),
    });
  }

  const limit = rateLimit(`voice-vision:${userId}`, { capacity: 12, refillPerMinute: 12 });
  if (!limit.ok) {
    return jsonNoStore(
      {
        error: "Too many live requests. Please wait a moment and try again.",
        code: "RATE_LIMITED",
      },
      429,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  // 2. Kill switch + fail-closed consent + monthly AI budget.
  if (isAiTaskKilled("chat")) {
    return jsonNoStore(
      { error: "Live assistant is temporarily unavailable.", code: "AI_PROVIDER_KILLED" },
      503,
    );
  }
  const withdrawn = await consentWithdrawn(userId, "ai_processing").catch(() => true);
  if (withdrawn) {
    return jsonNoStore(
      {
        error:
          "AI processing is turned off in your privacy settings. Turn it back on in Settings to use Live Camera.",
        code: "AI_CONSENT_WITHDRAWN",
      },
      403,
    );
  }

  // 3. Validate and sanitize camera frame (EXIF strip + resize) BEFORE consuming budget.
  let sanitizedFrame: { dataUrl: string; bytesOut: number } | null = null;
  if (imageBase64 && imageBase64.trim().length > 0) {
    try {
      sanitizedFrame = await sanitizeCameraFrame(imageBase64);
    } catch (err) {
      const code = err instanceof Error ? err.message : "INVALID_IMAGE";
      if (code === "INVALID_IMAGE_DIMENSIONS") {
        return jsonNoStore(
          {
            error: "Camera frame must be at least 32x32 pixels. Please try again.",
            code,
          },
          422,
        );
      }
      return jsonNoStore(
        {
          error:
            code === "INVALID_IMAGE_SIZE"
              ? "Camera frame is too large. Please try again."
              : "Camera frame format was not recognized. Use JPEG, PNG, or WebP.",
          code,
        },
        400,
      );
    }
  }

  // 4. Short-circuit obvious non-camera condition-seeking diagnosis requests before calling LLM (N1).
  if ((!sanitizedFrame && isDiagnosisSeeking(question)) || /\bdiagnose\s+me\b/i.test(question)) {
    return jsonNoStore({
      reply: VISION_DIAGNOSIS_REFUSAL,
      emergency: false,
      refusedDiagnosis: true,
      dosingGuard: false,
      disclaimer: aiDisclaimer("voice"),
      hasImage: Boolean(sanitizedFrame),
    });
  }

  // Offline/dev fixtures return deterministic non-diagnostic copy.
  if (fixturesEnabled()) {
    const safe = sanitizeVisionAnswer(
      question,
      sanitizedFrame
        ? "I received your camera frame and question in fixture mode. Real image reading runs against the configured vision model."
        : "Fixture mode response for your live voice question.",
    );
    return jsonNoStore({
      reply: safe.text,
      emergency: safe.emergencyIntercept,
      refusedDiagnosis: safe.refusedDiagnosis,
      dosingGuard: safe.dosingGuard,
      disclaimer: safe.disclaimer,
      hasImage: Boolean(sanitizedFrame),
    });
  }

  const startedAt = Date.now();
  let budgetCharged = false;
  let budgetMonth: string | undefined;
  try {
    // Resolve endpoint & scrub context BEFORE charging monthly AI budget so config
    // errors or egress refusals never permanently burn user quota.
    const target = resolveVisionEndpoint();
    const patientContext = await getPatientVoiceContext(userId, locale).catch((err) => {
      logger.warn(
        {
          route: "/api/voice/vision",
          errName: err instanceof Error ? err.name : "unknown",
          locale,
        },
        "voice vision patient context fetch failed",
      );
      return null;
    });
    const compacted = patientContext ? compactVoiceContext(patientContext, 12_000) : null;
    const rawContextJson = compacted ? JSON.stringify(compacted) : "{}";

    const knownNames = new Set<string>();
    if (patientContext?.displayName) knownNames.add(patientContext.displayName);
    for (const appt of patientContext?.appointmentHistory ?? []) {
      if (appt.providerName) knownNames.add(appt.providerName);
    }
    for (const appt of patientContext?.upcomingAppointments ?? []) {
      if (appt.providerName) knownNames.add(appt.providerName);
    }
    const scrubNames = [...knownNames].filter((n) => n.trim().length >= 2);

    const scrubSession = createEgressScrubSession();
    const scrubIfHosted = (text: string) =>
      target.provider === "groq"
        ? scrubForExternalApi(text, { redactDates: false, names: scrubNames }, scrubSession)
            .sanitizedText
        : text;

    // Framing only: emergency intercept and the diagnosis short-circuit
    // above have already run on the full question, unchanged. This flag
    // only tells the prompt to answer a conversation-recall turn from the
    // history messages below instead of refusing it as out of scope.
    const conversationTurn = isConversationReferencingVisionUtterance(question);
    const systemPrompt = buildVisionSystemPrompt({
      patientContextJson: scrubIfHosted(rawContextJson),
      locale,
      hasImage: Boolean(sanitizedFrame),
      conversationTurn,
    });

    const messages: Array<{ role: string; content: unknown }> = [
      { role: "system", content: systemPrompt },
      ...history.slice(-6).map((turn) => ({
        role: turn.role,
        content: scrubIfHosted(turn.content),
      })),
      {
        role: "user",
        content: sanitizedFrame
          ? [
              { type: "text", text: scrubIfHosted(llmQuestion) },
              { type: "image_url", image_url: { url: sanitizedFrame.dataUrl } },
            ]
          : scrubIfHosted(llmQuestion),
      },
    ];

    try {
      const budget = await consumeAiBudget(userId, 1, { skipConsentCheck: true });
      budgetMonth = budget.month;
      budgetCharged = true;
    } catch (error) {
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
      if (error instanceof AiProviderKilledError) {
        return jsonNoStore(
          { error: "Live assistant is temporarily unavailable.", code: error.code },
          503,
        );
      }
      throw error;
    }

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;

    const requestBody: Record<string, unknown> = {
      model: target.model,
      messages,
      temperature: 0.2,
      max_tokens: 320,
    };
    if (target.provider === "groq" && /qwen/i.test(target.model)) {
      requestBody.reasoning_effort = "none";
    }

    const upstream = await fetch(target.url, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(25_000),
    });

    if (!upstream.ok) {
      if (budgetCharged) await refundAiBudget(userId, 1, budgetMonth);
      logger.warn(
        {
          route: "/api/voice/vision",
          provider: target.provider,
          status: upstream.status,
          hasImage: Boolean(sanitizedFrame),
        },
        "vision upstream error",
      );
      return jsonNoStore(
        {
          error:
            upstream.status === 429
              ? "Live assistant is busy right now. Please wait a few seconds and try again."
              : "Live camera assistant is temporarily unavailable. You can still use Record Chat or try again.",
          code: "VISION_UNAVAILABLE",
        },
        upstream.status === 429 ? 429 : 502,
      );
    }

    const data = (await upstream.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const rawContent = data?.choices?.[0]?.message?.content;
    const rawText = typeof rawContent === "string" ? rawContent : "";
    const restored =
      target.provider === "groq" && scrubSession.tokenToValue.size > 0
        ? restoreFromEgressSession(rawText, scrubSession)
        : rawText;

    const safe = sanitizeVisionAnswer(question, restored);
    logger.info(
      {
        route: "/api/voice/vision",
        provider: target.provider,
        hasImage: Boolean(sanitizedFrame),
        imageBytesOut: sanitizedFrame?.bytesOut ?? 0,
        locale,
        latencyMs: Date.now() - startedAt,
        refusedDiagnosis: safe.refusedDiagnosis,
        conversationTurn,
      },
      "voice vision turn complete",
    );

    return jsonNoStore({
      reply: safe.text,
      emergency: safe.emergencyIntercept,
      refusedDiagnosis: safe.refusedDiagnosis,
      dosingGuard: safe.dosingGuard,
      disclaimer: safe.disclaimer,
      hasImage: Boolean(sanitizedFrame),
    });
  } catch (err) {
    if (budgetCharged) await refundAiBudget(userId, 1, budgetMonth);
    logger.error(
      {
        route: "/api/voice/vision",
        errName: err instanceof Error ? err.name : "unknown",
        hasImage: Boolean(sanitizedFrame),
        latencyMs: Date.now() - startedAt,
      },
      "voice vision turn failed",
    );
    return jsonNoStore(
      {
        error: "Live camera assistant is temporarily unavailable. Please try again in a moment.",
        code: "VISION_UNAVAILABLE",
      },
      503,
    );
  }
}
