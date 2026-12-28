import { assertAllowedGatewayUrl, assertLoopbackOllamaEndpoint, serverEnv } from "./env.ts";
import { FixtureChatModel, fixturesEnabled } from "./fixtures.ts";
import { PROMPT_VERSIONS, withLlmTrace } from "./llm-observability.ts";
import { ChatGroq } from "@langchain/groq";
import { ChatOllama } from "@langchain/ollama";
import {
  DEFAULT_LLM_ROUTES,
  OpenAiCompatibleClient,
  type LlmMessage,
  type LlmRoutesTable,
} from "../server/llm/index.ts";
import {
  createEgressScrubSession,
  restoreFromEgressSession,
  scrubForExternalApi,
  type EgressScrubSession,
} from "../server/security/egress-guard.ts";

export type LLMTask =
  | "extract"
  | "enrich"
  | "summary"
  | "visualize"
  | "chat"
  | "triage"
  | "translate"
  | "scheduler"
  | "follow-up";

const taskOptions: Record<LLMTask, { temperature: number; maxTokens: number }> = {
  extract: { temperature: 0, maxTokens: 6000 },
  enrich: { temperature: 0, maxTokens: 3000 },
  summary: { temperature: 0.25, maxTokens: 1500 },
  visualize: { temperature: 0.1, maxTokens: 800 },
  chat: { temperature: 0.25, maxTokens: 1500 },
  triage: { temperature: 0.1, maxTokens: 1200 },
  translate: { temperature: 0.1, maxTokens: 2000 },
  scheduler: { temperature: 0.4, maxTokens: 1600 },
  "follow-up": { temperature: 0.3, maxTokens: 500 },
};

/** Runtime list of the tasks, so coverage can be asserted instead of assumed. */
export const LLM_TASKS = Object.keys(taskOptions) as LLMTask[];

function runtimeSetting(
  name: string,
  value: string | undefined,
  developmentDefault: string,
): string {
  const configured = value?.trim();
  if (configured) return configured;
  if (serverEnv.NODE_ENV !== "production") return developmentDefault;
  throw new Error(`${name} must be configured in production`);
}

/**
 * Free-tier headroom: Groq enforces TPM/RPD limits per model, so each
 * pipeline stage can use its own bucket. GROQ_MODEL remains the default for
 * every task; set the optional overrides to spread load without paying more.
 */
export function groqModelForTask(task: LLMTask): string {
  const base = runtimeSetting("GROQ_MODEL", serverEnv.GROQ_MODEL, "openai/gpt-oss-20b");
  if (task === "extract") return serverEnv.GROQ_EXTRACT_MODEL?.trim() || base;
  if (task === "enrich" || task === "summary" || task === "visualize") {
    const override =
      task === "enrich" || task === "visualize"
        ? serverEnv.GROQ_ENRICH_MODEL
        : serverEnv.GROQ_SUMMARY_MODEL;
    return override?.trim() || base;
  }
  return serverEnv.GROQ_CHAT_MODEL?.trim() || base;
}

export function isRateLimitError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return typeof error === "string" && /429|rate limit/i.test(error);
  }
  const candidate = error as { status?: unknown; code?: unknown; message?: unknown };
  if (
    candidate.status === 429 ||
    candidate.code === 429 ||
    candidate.code === "rate_limit_exceeded"
  )
    return true;
  return /429|rate limit/i.test(String(candidate.message ?? ""));
}

/** Honor Groq's `retry-after` hint ("try again in 43.8s"); otherwise back off. */
export function rateLimitDelayMs(error: unknown, attempt: number): number {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const hinted = text.match(/try again in ([\d.]+)s/i);
  if (hinted) return Math.min(60_000, Math.ceil(Number.parseFloat(hinted[1]) * 1000) + 500);
  return Math.min(60_000, 4_000 * 2 ** attempt);
}

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_MESSAGE =
  /overload|timeout|temporar|try again|fetch failed|socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|service unavailable|bad gateway|gateway timeout|internal error/i;

/**
 * Retryable provider failures: rate limits plus overloaded/unreachable
 * servers and dropped connections. Groq free tier returns 503/500/overload
 * under load as often as 429 — retrying only 429 leaves booking turns
 * failing with a generic error. Only used pre-first-chunk, where repeating
 * the same prompt is side-effect free.
 */
export function isTransientLLMError(error: unknown): boolean {
  if (isRateLimitError(error)) return true;
  if (typeof error === "string") return TRANSIENT_MESSAGE.test(error);
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: unknown; code?: unknown; message?: unknown };
  if (typeof candidate.status === "number" && TRANSIENT_STATUS.has(candidate.status)) return true;
  if (typeof candidate.code === "number" && TRANSIENT_STATUS.has(candidate.code)) return true;
  return TRANSIENT_MESSAGE.test(String(candidate.message ?? ""));
}

/**
 * Invoke an LLM call, transparently retrying transient provider failures.
 * Quality-neutral: same model and prompt, with provider-directed backoff.
 */
export async function invokeWithRetry<T>(
  invoke: () => Promise<T>,
  options?: { retries?: number; sleep?: (ms: number) => Promise<void> },
): Promise<T> {
  const retries = options?.retries ?? 2;
  const sleep =
    options?.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await invoke();
    } catch (error) {
      lastError = error;
      if (!isTransientLLMError(error) || attempt === retries) throw error;
      await sleep(rateLimitDelayMs(error, attempt));
    }
  }
  throw lastError;
}

/**
 * The narrow interface every call site actually relies on.
 *
 * Declared once so `getLLM()` has one return type whether it returns a real
 * provider or a fixture. Without this the inferred union of two unrelated model
 * types leaks into every caller.
 */
export interface ChatModel {
  invoke(input: unknown): Promise<{ content: string }>;
}

export class AiProviderKilledError extends Error {
  readonly code = "AI_PROVIDER_KILLED";
  readonly task: LLMTask;
  constructor(task: LLMTask) {
    super(`AI task "${task}" is disabled by kill switch`);
    this.name = "AiProviderKilledError";
    this.task = task;
  }
}

/** Per-task kill switches (Goal 6/7): AI_KILL_<TASK>=true disables the task everywhere. */
export function isAiTaskKilled(task: LLMTask): boolean {
  const key = `AI_KILL_${task.replace(/-/g, "_").toUpperCase()}` as keyof typeof serverEnv;
  return (
    String(serverEnv[key] ?? "")
      .trim()
      .toLowerCase() === "true"
  );
}

function ollamaModel() {
  return runtimeSetting("OLLAMA_MODEL", serverEnv.OLLAMA_MODEL, "qwen2.5:7b");
}

function toGatewayMessages(input: unknown): LlmMessage[] {
  if (typeof input === "string") return [{ role: "user", content: input }];
  if (!Array.isArray(input)) {
    return [{ role: "user", content: llmContentToText(input) }];
  }
  const out: LlmMessage[] = [];
  for (const item of input) {
    if (typeof item === "string") {
      out.push({ role: "user", content: item });
      continue;
    }
    if (item && typeof item === "object") {
      const msg = item as {
        _getType?: () => string;
        type?: unknown;
        role?: unknown;
        content?: unknown;
      };
      const kind = String(msg._getType?.() ?? msg.role ?? msg.type ?? "user").toLowerCase();
      const role: LlmMessage["role"] =
        kind === "system" ? "system" : kind === "ai" || kind === "assistant" ? "assistant" : "user";
      out.push({ role, content: llmContentToText(msg.content) });
    }
  }
  return out.length > 0 ? out : [{ role: "user", content: "" }];
}

function gatewayModel() {
  return runtimeSetting("LLM_GATEWAY_MODEL", serverEnv.LLM_GATEWAY_MODEL, "qwen2.5:7b");
}

export function extractionSettings() {
  const provider = fixturesEnabled()
    ? "fixture"
    : (serverEnv.AI_PROVIDER || "ollama").trim().toLowerCase();
  return {
    llmProvider: provider,
    llmModel:
      provider === "fixture"
        ? "fixture"
        : provider === "groq"
          ? groqModelForTask("extract")
          : provider === "gateway"
            ? gatewayModel()
            : ollamaModel(),
    temperature: taskOptions.extract.temperature,
    seed: null,
  };
}

export function getLLM(task: LLMTask = "chat"): ChatModel {
  if (isAiTaskKilled(task)) throw new AiProviderKilledError(task);
  const provider = (serverEnv.AI_PROVIDER || "ollama").trim().toLowerCase();

  // Gap B (Goal 2/7) + SysCrit hardening + ADR-0045:
  // Hosted inference is refused unless explicitly opted in for non-PHI/staging
  // runs. In production, ALLOW_HOSTED_PHI_LLM alone does NOT waive the refusal;
  // only the explicit double-key pre-release mode (ALLOW_HOSTED_PHI_LLM=true
  // AND PRE_RELEASE_ALLOW_HOSTED_LLM=true) allows Groq with automatic egress
  // PII scrubbing and in-memory restoration.
  if (provider === "groq") {
    if (serverEnv.NODE_ENV === "production") {
      if (!serverEnv.ALLOW_HOSTED_PHI_LLM || !serverEnv.PRE_RELEASE_ALLOW_HOSTED_LLM) {
        throw new Error(
          `Refusing hosted provider "groq" in production for task "${task}": PHI stays on the self-hosted provider (AI_PROVIDER=ollama). ` +
            "ALLOW_HOSTED_PHI_LLM is a non-production synthetic/staging opt-in only (limited pre-release also requires PRE_RELEASE_ALLOW_HOSTED_LLM=true per ADR-0045).",
        );
      }
    } else if (!serverEnv.ALLOW_HOSTED_PHI_LLM) {
      throw new Error(
        `Refusing to send PHI to hosted provider "groq" for task "${task}". ` +
          "Self-hosted LLM is the default (AI_PROVIDER=ollama). For non-PHI/staging/synthetic runs only, " +
          "set ALLOW_HOSTED_PHI_LLM=true.",
      );
    }
  }

  // T0.12: development fixtures short-circuit every provider call. They are
  // refused in production by the boot gate, and FixtureChatModel re-checks that
  // refusal itself, so an invented value can never be returned as a real result.
  if (fixturesEnabled()) {
    return withLlmTrace(new FixtureChatModel(task), {
      task,
      model: "fixture",
      promptVersion: PROMPT_VERSIONS[task],
    });
  }

  const options = taskOptions[task];

  if (provider === "groq") {
    const apiKey = serverEnv.GROQ_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("GROQ_API_KEY is required when AI_PROVIDER=groq");
    }

    const model = groqModelForTask(task);
    const groqClient = new ChatGroq({
      apiKey,
      model,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
    }) as unknown as ChatModel;
    // ADR-0045: scrub direct identifiers (email, phone, Aadhaar, ABHA, PAN) and
    // block secret leakage before any prompt leaves the server for Groq, keeping
    // report/appointment dates intact and restoring placeholders strictly in memory.
    const scrubbedAdapter: ChatModel = {
      async invoke(input: unknown) {
        const session = createEgressScrubSession();
        const sanitized = scrubLlmInput(input, session);
        const res = await groqClient.invoke(sanitized);
        const text = llmContentToText(res.content);
        const restored =
          session.tokenToValue.size > 0 ? restoreFromEgressSession(text, session) : text;
        return { content: restored };
      },
    };
    return withLlmTrace(scrubbedAdapter, { task, model, promptVersion: PROMPT_VERSIONS[task] });
  }

  if (provider === "ollama") {
    const model = ollamaModel();
    const baseUrl = runtimeSetting(
      "OLLAMA_BASE_URL",
      serverEnv.OLLAMA_BASE_URL,
      "http://127.0.0.1:11434",
    );
    if (serverEnv.NODE_ENV === "production") assertLoopbackOllamaEndpoint(baseUrl);
    return withLlmTrace(
      new ChatOllama({
        baseUrl,
        model,
        temperature: options.temperature,
        numPredict: options.maxTokens,
        maxRetries: 2,
      }) as unknown as ChatModel,
      { task, model, promptVersion: PROMPT_VERSIONS[task] },
    );
  }

  if (provider === "gateway") {
    const model = gatewayModel();
    const baseLabel = serverEnv.LLM_GATEWAY_BASE_URL?.trim()
      ? "LLM_GATEWAY_BASE_URL"
      : "VLLM_BASE_URL";
    const baseUrl = runtimeSetting(
      baseLabel,
      serverEnv.LLM_GATEWAY_BASE_URL || serverEnv.VLLM_BASE_URL,
      "http://127.0.0.1:8000",
    );
    assertAllowedGatewayUrl(baseUrl, serverEnv.NODE_ENV, baseLabel);
    const fallbackLabel = serverEnv.LLM_GATEWAY_FALLBACK_BASE_URL?.trim()
      ? "LLM_GATEWAY_FALLBACK_BASE_URL"
      : "OLLAMA_BASE_URL";
    const fallbackUrl =
      serverEnv.LLM_GATEWAY_FALLBACK_BASE_URL?.trim() ||
      serverEnv.OLLAMA_BASE_URL?.trim() ||
      undefined;
    if (fallbackUrl) {
      assertAllowedGatewayUrl(fallbackUrl, serverEnv.NODE_ENV, fallbackLabel);
    }
    const baseRoute = DEFAULT_LLM_ROUTES[task];
    const routes: LlmRoutesTable | undefined =
      fallbackUrl && baseRoute
        ? {
            [task]: {
              ...baseRoute,
              primary: { ...baseRoute.primary, model, baseUrl },
              secondary: {
                provider: "ollama",
                model: serverEnv.OLLAMA_MODEL?.trim() || model,
                baseUrl: fallbackUrl,
              },
            },
          }
        : undefined;
    const client = new OpenAiCompatibleClient({
      baseUrl,
      provider: "vllm",
      model,
      apiKey: serverEnv.LLM_GATEWAY_API_KEY?.trim() || undefined,
      routes,
      endpoints: fallbackUrl ? { ollama: { baseUrl: fallbackUrl } } : undefined,
      nodeEnv: serverEnv.NODE_ENV,
    });
    const adapter: ChatModel = {
      async invoke(input: unknown) {
        const res = await client.complete({
          task,
          model,
          messages: toGatewayMessages(input),
          temperature: options.temperature,
          maxTokens: options.maxTokens,
          tenantCtx: { dataClass: "phi" },
        });
        return { content: res.content };
      },
    };
    return withLlmTrace(adapter, { task, model, promptVersion: PROMPT_VERSIONS[task] });
  }

  throw new Error(`Unsupported AI_PROVIDER "${provider}". Use "ollama", "gateway", or "groq".`);
}

function scrubLlmInput(input: unknown, session: EgressScrubSession): unknown {
  if (typeof input === "string") {
    return scrubForExternalApi(input, { redactDates: false }, session).sanitizedText;
  }
  if (!Array.isArray(input)) return input;
  return input.map((item) => {
    if (typeof item === "string") {
      return scrubForExternalApi(item, { redactDates: false }, session).sanitizedText;
    }
    if (item && typeof item === "object" && "content" in item) {
      const msg = item as {
        content: unknown;
        _getType?: () => string;
        type?: unknown;
        role?: unknown;
      };
      const scrubbedContent =
        typeof msg.content === "string"
          ? scrubForExternalApi(msg.content, { redactDates: false }, session).sanitizedText
          : Array.isArray(msg.content)
            ? msg.content.map((part) => {
                if (typeof part === "string") {
                  return scrubForExternalApi(part, { redactDates: false }, session).sanitizedText;
                }
                if (
                  part &&
                  typeof part === "object" &&
                  "text" in part &&
                  typeof (part as { text?: unknown }).text === "string"
                ) {
                  return {
                    ...part,
                    text: scrubForExternalApi(
                      (part as { text: string }).text,
                      { redactDates: false },
                      session,
                    ).sanitizedText,
                  };
                }
                return part;
              })
            : msg.content;
      const kind = String(msg._getType?.() ?? msg.role ?? msg.type ?? "user").toLowerCase();
      const role =
        kind === "system" ? "system" : kind === "ai" || kind === "assistant" ? "assistant" : "user";
      return { role, content: scrubbedContent };
    }
    return item;
  });
}

/** Normalize LangChain provider output without leaking provider-specific shapes. */
export function llmContentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(llmContentToText).join("");
  if (!content || typeof content !== "object") return "";

  const part = content as { text?: unknown; content?: unknown };
  if (typeof part.text === "string") return part.text;
  if (part.content !== undefined) return llmContentToText(part.content);
  return "";
}
