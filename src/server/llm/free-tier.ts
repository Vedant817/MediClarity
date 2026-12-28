// Pre-release ₹0 free-tier OpenAI-compatible API gateway presets & cooldown fallback.
//
// Keeps laptop GPU/RAM completely free (zero local Ollama weights required) while
// enforcing Non-Negotiable N7 unconditionally:
// - Hosted free-tier APIs (Groq, OpenRouter `:free`, Hugging Face Inference) are
//   strictly for `dataClass: "synthetic" | "public"` in non-production environments.
// - ANY request with `dataClass === "phi"` OR `nodeEnv === "production"` fails closed
//   with `DisallowedPhiProviderError`.
// - Every outbound message is passed through `scrubForExternalApi` first so raw
//   secrets are blocked and accidental PII is replaced with ephemeral placeholders.
import {
  createEgressScrubSession,
  restoreFromEgressSession,
  scrubForExternalApi,
  SecretEgressBlockedError,
  type EgressScrubOptions,
} from "../security/egress-guard.ts";
import {
  LlmHttpError,
  LlmTimeoutError,
  OpenAiCompatibleClient,
  isTransientGatewayError,
  parseRetryAfterMs,
} from "./openai-compat.ts";
import { DisallowedPhiProviderError } from "./policy.ts";
import type { LlmClient, LlmCompleteRequest, LlmCompleteResponse, LlmMessage } from "./types.ts";

export type FreeTierPresetId = "groq" | "openrouter" | "huggingface";

export interface FreeTierPreset {
  readonly id: FreeTierPresetId;
  readonly label: string;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly dataClassRestriction: "non_phi_only";
}

/**
 * Verified OpenAI-compatible base URLs for ₹0 free-tier pre-release dev/eval.
 * None of these may receive production PHI (Playbook §1 N7).
 */
export const FREE_TIER_API_PRESETS: Readonly<Record<FreeTierPresetId, FreeTierPreset>> =
  Object.freeze({
    groq: {
      id: "groq",
      label: "Groq Free Tier (non-PHI dev/eval only)",
      baseUrl: "https://api.groq.com/openai/v1",
      defaultModel: "llama-3.3-70b-versatile",
      dataClassRestriction: "non_phi_only",
    },
    openrouter: {
      id: "openrouter",
      label: "OpenRouter :free (non-PHI dev/eval only)",
      baseUrl: "https://openrouter.ai/api/v1",
      defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
      dataClassRestriction: "non_phi_only",
    },
    huggingface: {
      id: "huggingface",
      label: "Hugging Face Inference Router (non-PHI dev/eval only)",
      baseUrl: "https://router.huggingface.co/v1",
      defaultModel: "Qwen/Qwen2.5-7B-Instruct",
      dataClassRestriction: "non_phi_only",
    },
  });

export interface FreeTierProviderSlot {
  readonly id: FreeTierPresetId | string;
  readonly client: LlmClient;
  readonly defaultModel: string;
}

export interface FreeTierFallbackClientOptions {
  readonly providers: readonly FreeTierProviderSlot[];
  readonly nodeEnv?: string;
  readonly baseCooldownMs?: number;
  readonly maxCooldownMs?: number;
  readonly now?: () => number;
  readonly scrubOptions?: EgressScrubOptions;
}

interface CooldownState {
  untilMs: number;
  consecutiveFailures: number;
}

export class FreeTierPoolExhaustedError extends Error {
  readonly code = "FREE_TIER_POOL_EXHAUSTED" as const;
  readonly attemptedProviders: readonly string[];

  constructor(attemptedProviders: readonly string[]) {
    super(
      `All configured free-tier API providers are unavailable or cooling down (${attemptedProviders.join(", ") || "none"})`,
    );
    this.name = "FreeTierPoolExhaustedError";
    this.attemptedProviders = attemptedProviders;
  }
}

/**
 * Multi-provider free-tier LLM router with:
 * - Hard N7 refusal (`phi` or `production` throws immediately)
 * - Automatic secret blocking + reversible ephemeral PII scrubbing
 * - Per-provider 429/5xx/timeout cooldown circuit breaker (honors Retry-After)
 */
export class FreeTierFallbackClient implements LlmClient {
  private readonly providers: readonly FreeTierProviderSlot[];
  private readonly nodeEnv: string;
  private readonly baseCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly now: () => number;
  private readonly scrubOptions: EgressScrubOptions;
  private readonly cooldowns = new Map<string, CooldownState>();

  constructor(options: FreeTierFallbackClientOptions) {
    if (!options.providers.length) {
      throw new Error("FreeTierFallbackClient requires at least one provider slot");
    }
    this.providers = options.providers;
    this.nodeEnv = (options.nodeEnv ?? "development").trim().toLowerCase();
    this.baseCooldownMs = options.baseCooldownMs ?? 15_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 300_000;
    this.now = options.now ?? (() => Date.now());
    this.scrubOptions = options.scrubOptions ?? {};
  }

  getCooldownUntil(providerId: string): number {
    return this.cooldowns.get(providerId)?.untilMs ?? 0;
  }

  private isCoolingDown(providerId: string, nowMs: number): boolean {
    const state = this.cooldowns.get(providerId);
    return Boolean(state && state.untilMs > nowMs);
  }

  private recordFailure(providerId: string, err: unknown, nowMs: number): void {
    const prev = this.cooldowns.get(providerId)?.consecutiveFailures ?? 0;
    const nextCount = prev + 1;
    let cooldownMs = Math.min(this.baseCooldownMs * 2 ** (nextCount - 1), this.maxCooldownMs);
    if (err instanceof LlmHttpError && err.status === 429 && err.retryAfterMs !== null) {
      cooldownMs = Math.min(Math.max(err.retryAfterMs, this.baseCooldownMs), this.maxCooldownMs);
    }
    this.cooldowns.set(providerId, {
      untilMs: nowMs + cooldownMs,
      consecutiveFailures: nextCount,
    });
  }

  private recordSuccess(providerId: string): void {
    this.cooldowns.delete(providerId);
  }

  async complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse> {
    const dataClass = request.tenantCtx.dataClass;
    if (this.nodeEnv === "production") {
      throw new DisallowedPhiProviderError(
        "free-tier-pool",
        dataClass,
        this.nodeEnv,
        "Free-tier hosted API pool is unconditionally disabled in production (N7).",
      );
    }
    if (dataClass === "phi") {
      throw new DisallowedPhiProviderError(
        "free-tier-pool",
        dataClass,
        this.nodeEnv,
        "Free-tier hosted API pool refuses dataClass='phi'; use self-hosted vLLM/Ollama or synthetic/public data.",
      );
    }

    // Share one ephemeral scrub session across all messages so placeholder IDs
    // never collide between system/user/assistant turns.
    const scrubSession = createEgressScrubSession();
    const safeMessages: LlmMessage[] = request.messages.map((msg) => ({
      ...msg,
      content: scrubForExternalApi(msg.content, this.scrubOptions, scrubSession).sanitizedText,
    }));

    const nowMs = this.now();
    const attempted: string[] = [];

    for (const slot of this.providers) {
      if (this.isCoolingDown(slot.id, nowMs)) {
        attempted.push(`${slot.id}:cooldown`);
        continue;
      }
      attempted.push(slot.id);
      try {
        const response = await slot.client.complete({
          ...request,
          model: request.model || slot.defaultModel,
          messages: safeMessages,
          tenantCtx: request.tenantCtx,
        });
        this.recordSuccess(slot.id);
        const content =
          scrubSession.tokenToValue.size > 0
            ? restoreFromEgressSession(response.content, scrubSession)
            : response.content;
        return { ...response, content };
      } catch (err) {
        if (err instanceof SecretEgressBlockedError || err instanceof DisallowedPhiProviderError) {
          throw err;
        }
        if (err instanceof LlmTimeoutError || isTransientGatewayError(err)) {
          this.recordFailure(slot.id, err, nowMs);
          continue;
        }
        // Auth/config errors (401/403/404) cool down too so fallback continues gracefully.
        if (
          err instanceof LlmHttpError &&
          (err.status === 401 || err.status === 403 || err.status === 404)
        ) {
          this.recordFailure(slot.id, err, nowMs);
          continue;
        }
        throw err;
      }
    }

    throw new FreeTierPoolExhaustedError(attempted);
  }
}

export interface BuildFreeTierPoolConfig {
  readonly groqApiKey?: string;
  readonly openRouterApiKey?: string;
  readonly huggingFaceApiKey?: string;
  readonly nodeEnv?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Assemble a zero-cost non-PHI dev/eval fallback client from whichever free-tier
 * API keys are present. Returns `null` if no free-tier keys are configured.
 */
export function buildFreeTierDevClient(
  config: BuildFreeTierPoolConfig,
): FreeTierFallbackClient | null {
  const nodeEnv = (config.nodeEnv ?? "development").trim().toLowerCase();
  if (nodeEnv === "production") return null;

  const slots: FreeTierProviderSlot[] = [];
  const timeoutMs = config.timeoutMs ?? 25_000;

  if (config.groqApiKey?.trim()) {
    const preset = FREE_TIER_API_PRESETS.groq;
    slots.push({
      id: preset.id,
      defaultModel: preset.defaultModel,
      client: new OpenAiCompatibleClient({
        provider: "groq",
        baseUrl: preset.baseUrl,
        apiKey: config.groqApiKey.trim(),
        model: preset.defaultModel,
        defaultTimeoutMs: timeoutMs,
        nodeEnv,
        fetchImpl: config.fetchImpl,
        maxRetries: 0,
      }),
    });
  }

  if (config.openRouterApiKey?.trim()) {
    const preset = FREE_TIER_API_PRESETS.openrouter;
    slots.push({
      id: preset.id,
      defaultModel: preset.defaultModel,
      client: new OpenAiCompatibleClient({
        provider: "gateway",
        baseUrl: preset.baseUrl,
        apiKey: config.openRouterApiKey.trim(),
        model: preset.defaultModel,
        defaultTimeoutMs: timeoutMs,
        nodeEnv,
        fetchImpl: config.fetchImpl,
        maxRetries: 0,
      }),
    });
  }

  if (config.huggingFaceApiKey?.trim()) {
    const preset = FREE_TIER_API_PRESETS.huggingface;
    slots.push({
      id: preset.id,
      defaultModel: preset.defaultModel,
      client: new OpenAiCompatibleClient({
        provider: "gateway",
        baseUrl: preset.baseUrl,
        apiKey: config.huggingFaceApiKey.trim(),
        model: preset.defaultModel,
        defaultTimeoutMs: timeoutMs,
        nodeEnv,
        fetchImpl: config.fetchImpl,
        maxRetries: 0,
      }),
    });
  }

  if (slots.length === 0) return null;
  return new FreeTierFallbackClient({ providers: slots, nodeEnv });
}

export { parseRetryAfterMs };
