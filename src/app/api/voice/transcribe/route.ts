import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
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
import { rateLimit } from "@/lib/rate-limit";
import { isVoiceLocale } from "@/config/voice-languages";
import { DEFAULT_GROQ_STT_MODEL, detectAudioFormat, MAX_AUDIO_BYTES } from "@/lib/voice-vision";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_AUDIO_BODY_BYTES = MAX_AUDIO_BYTES + 256 * 1024;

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

function jsonNoStore(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  const headers = new Headers(extraHeaders);
  headers.set("Cache-Control", "no-store, private");
  return NextResponse.json(body, { status, headers });
}

function resolveSttEndpoint(): {
  url: string;
  apiKey?: string;
  model: string;
  provider: "groq" | "gateway";
} {
  const provider = (serverEnv.AI_PROVIDER || "gateway").trim().toLowerCase();
  if (provider === "groq") {
    if (serverEnv.NODE_ENV === "production") {
      if (!serverEnv.ALLOW_HOSTED_PHI_LLM || !serverEnv.PRE_RELEASE_ALLOW_HOSTED_LLM) {
        throw new Error("HOSTED_STT_REFUSED");
      }
    } else if (!serverEnv.ALLOW_HOSTED_PHI_LLM) {
      throw new Error("HOSTED_STT_REFUSED");
    }
    const apiKey = serverEnv.GROQ_API_KEY?.trim();
    if (!apiKey) throw new Error("GROQ_KEY_MISSING");
    return {
      url: "https://api.groq.com/openai/v1/audio/transcriptions",
      apiKey,
      model: serverEnv.GROQ_STT_MODEL?.trim() || DEFAULT_GROQ_STT_MODEL,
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
    return {
      url: `${normalizedBase}/v1/audio/transcriptions`,
      apiKey: serverEnv.LLM_GATEWAY_API_KEY?.trim() || undefined,
      model: serverEnv.GROQ_STT_MODEL?.trim() || DEFAULT_GROQ_STT_MODEL,
      provider: "gateway",
    };
  }
  throw new Error("UNSUPPORTED_PROVIDER");
}

/**
 * Ephemeral short-clip speech-to-text endpoint for mobile Live Camera + Voice (ADR-0050).
 * Audio exists strictly in request RAM and is never persisted or logged (N5).
 */
export async function POST(request: Request) {
  if (!isFeatureEnabled("voice") || !isFeatureEnabled("voiceVision")) {
    return featureDisabledResponse("voiceVision");
  }
  const { userId } = await auth();
  if (!userId) return jsonNoStore({ error: "Unauthorized" }, 401);

  const limit = rateLimit(`voice-stt:${userId}`, { capacity: 20, refillPerMinute: 20 });
  if (!limit.ok) {
    return jsonNoStore(
      { error: "Too many voice clips. Please wait a moment.", code: "RATE_LIMITED" },
      429,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  if (isAiTaskKilled("chat")) {
    return jsonNoStore(
      { error: "Voice transcription is temporarily unavailable.", code: "AI_PROVIDER_KILLED" },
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

  let rawBody: Uint8Array | null;
  try {
    rawBody = await readBodyWithLimit(request, MAX_AUDIO_BODY_BYTES);
  } catch {
    return jsonNoStore({ error: "Could not read audio upload." }, 400);
  }
  if (rawBody === null) {
    return jsonNoStore({ error: "Audio clip must be between 1 byte and 2 MB." }, 413);
  }

  let formData: FormData;
  try {
    const formHeaders = new Headers();
    const contentType = request.headers.get("content-type");
    if (contentType) formHeaders.set("content-type", contentType);
    formData = await new Response(rawBody, { headers: formHeaders }).formData();
  } catch {
    return jsonNoStore({ error: "A multipart audio clip is required." }, 400);
  }
  const audio = formData.get("file");
  if (!(audio instanceof File)) {
    return jsonNoStore({ error: "No audio clip was provided." }, 400);
  }
  if (audio.size <= 0 || audio.size > MAX_AUDIO_BYTES) {
    return jsonNoStore({ error: "Audio clip must be between 1 byte and 2 MB." }, 400);
  }
  const bytes = new Uint8Array(await audio.arrayBuffer());
  const detected = detectAudioFormat(bytes);
  if (!detected) {
    return jsonNoStore({ error: "Unsupported or invalid audio format." }, 400);
  }
  // Always trust sniffed magic bytes — never client-supplied audio.type.
  const ext = detected.ext;
  const mime = detected.mime;

  const localeRaw = formData.get("locale");
  const locale = typeof localeRaw === "string" && isVoiceLocale(localeRaw) ? localeRaw : "en-IN";
  const langCode = locale.split("-")[0] || "en";

  if (fixturesEnabled()) {
    return jsonNoStore({ transcript: "What does this report show?" });
  }

  let budgetCharged = false;
  let budgetMonth: string | undefined;
  try {
    const target = resolveSttEndpoint();
    if (target.provider === "groq" && ext === "caf") {
      return jsonNoStore(
        {
          error:
            "CAF audio is not supported by speech transcription. Please use M4A, WebM, WAV, OGG, FLAC, or MP3.",
          code: "UNSUPPORTED_AUDIO_FORMAT",
        },
        415,
      );
    }
    const budget = await consumeAiBudget(userId, 1, { skipConsentCheck: true });
    budgetMonth = budget.month;
    budgetCharged = true;
    const out = new FormData();
    out.append("file", new Blob([bytes], { type: mime }), `clip.${ext}`);
    out.append("model", target.model);
    out.append("language", langCode);
    out.append("response_format", "json");

    const headers: Record<string, string> = {};
    if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;

    const upstream = await fetch(target.url, {
      method: "POST",
      headers,
      body: out,
      signal: AbortSignal.timeout(20_000),
    });
    if (!upstream.ok) {
      if (budgetCharged) await refundAiBudget(userId, 1, budgetMonth);
      logger.warn(
        { route: "/api/voice/transcribe", provider: target.provider, status: upstream.status },
        "voice stt upstream error",
      );
      return jsonNoStore(
        { error: "Could not transcribe audio right now. You can type your question instead." },
        upstream.status === 429 ? 429 : 502,
      );
    }
    const payload = (await upstream.json().catch(() => null)) as { text?: unknown } | null;
    const transcript = typeof payload?.text === "string" ? payload.text.trim().slice(0, 1_000) : "";
    return jsonNoStore({ transcript });
  } catch (err) {
    if (budgetCharged) await refundAiBudget(userId, 1, budgetMonth);
    if (err instanceof AiConsentWithdrawnError) {
      return jsonNoStore(
        { error: "AI processing is turned off in your privacy settings.", code: err.code },
        403,
      );
    }
    if (err instanceof AiBudgetExceededError) {
      return jsonNoStore({ error: "You have reached this month's AI limit.", code: err.code }, 429);
    }
    if (err instanceof AiProviderKilledError) {
      return jsonNoStore(
        { error: "Voice transcription is temporarily unavailable.", code: err.code },
        503,
      );
    }
    logger.error(
      { route: "/api/voice/transcribe", errName: err instanceof Error ? err.name : "unknown" },
      "voice stt failed",
    );
    return jsonNoStore(
      {
        error:
          "Voice transcription is temporarily unavailable. You can type your question instead.",
      },
      503,
    );
  }
}
