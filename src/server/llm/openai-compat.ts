// P3 T3.1 / T3.9 — Thin zero-dependency OpenAI-compatible HTTP client.
//
// Targets `<baseUrl>/v1/chat/completions` (vLLM, Ollama OpenAI-compat,
// self-hosted gateway) with native `fetch`, `AbortSignal.timeout`, guided
// `response_format: { type: "json_schema" }`, transient retry/backoff, and
// fail-closed PHI provider checks on every invocation.
//
// Security invariant (N5): NEVER log or echo prompt messages, completions, or
// raw upstream error bodies (which may echo user input).
import { assertProviderAllowed, resolveFallbackChain } from "./policy.ts";
import type {
  LlmClient,
  LlmCompleteRequest,
  LlmCompleteResponse,
  LlmJsonSchemaSpec,
  LlmProviderId,
  LlmRouteTarget,
  LlmRoutesTable,
  LlmTokenUsage,
} from "./types.ts";

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_MESSAGE =
  /overload|timeout|temporar|try again|fetch failed|socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|service unavailable|bad gateway|gateway timeout|internal error/i;

export class LlmTimeoutError extends Error {
  readonly code = "LLM_TIMEOUT" as const;
  readonly timeoutMs: number;
  readonly provider: LlmProviderId;

  constructor(provider: LlmProviderId, timeoutMs: number) {
    super(`LLM request to "${provider}" timed out after ${timeoutMs}ms`);
    this.name = "LlmTimeoutError";
    this.provider = provider;
    this.timeoutMs = timeoutMs;
  }
}

export class LlmHttpError extends Error {
  readonly code = "LLM_HTTP_ERROR" as const;
  readonly status: number;
  readonly provider: LlmProviderId;
  readonly retryAfterMs: number | null;

  constructor(provider: LlmProviderId, status: number, retryAfterMs: number | null = null) {
    // Deliberately omit response body to avoid echoing PHI into logs/errors.
    super(`LLM provider "${provider}" returned HTTP ${status}`);
    this.name = "LlmHttpError";
    this.provider = provider;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface OpenAiCompatibleEndpointConfig {
  baseUrl: string;
  apiKey?: string;
}

export interface OpenAiCompatibleClientOptions {
  baseUrl: string;
  provider?: LlmProviderId;
  model?: string;
  apiKey?: string;
  routes?: LlmRoutesTable;
  endpoints?: Partial<Record<LlmProviderId, OpenAiCompatibleEndpointConfig>>;
  nodeEnv?: string;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  defaultTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

export function isTransientGatewayError(error: unknown): boolean {
  if (error instanceof LlmTimeoutError) return false;
  if (error instanceof LlmHttpError) return TRANSIENT_STATUS.has(error.status);
  if (!error || typeof error !== "object") {
    return typeof error === "string" && TRANSIENT_MESSAGE.test(error);
  }
  const candidate = error as {
    status?: unknown;
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  if (candidate.name === "AbortError" || candidate.name === "TimeoutError") return false;
  if (typeof candidate.status === "number" && TRANSIENT_STATUS.has(candidate.status)) return true;
  if (typeof candidate.code === "number" && TRANSIENT_STATUS.has(candidate.code)) return true;
  return TRANSIENT_MESSAGE.test(String(candidate.message ?? ""));
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  const numericSeconds = Number(trimmed);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return Math.ceil(numericSeconds * 1000);
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return null;
}

function buildCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  if (clean.endsWith("/v1")) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

function normalizeSchemaSpec(
  schema: LlmJsonSchemaSpec | Record<string, unknown>,
): LlmJsonSchemaSpec {
  if (
    "name" in schema &&
    typeof schema.name === "string" &&
    "schema" in schema &&
    schema.schema &&
    typeof schema.schema === "object"
  ) {
    return {
      name: schema.name,
      schema: schema.schema as Record<string, unknown>,
      strict: typeof schema.strict === "boolean" ? schema.strict : true,
    };
  }
  return {
    name: "structured_output",
    schema: schema as Record<string, unknown>,
    strict: true,
  };
}

function extractMessageContent(choice: unknown): string {
  if (!choice || typeof choice !== "object") return "";
  const message = (choice as { message?: unknown }).message;
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return typeof (part as { text?: unknown }).text === "string"
            ? (part as { text: string }).text
            : "";
        }
        return "";
      })
      .join("");
  }
  return "";
}

function extractUsage(payload: unknown): LlmTokenUsage {
  const usage =
    payload && typeof payload === "object"
      ? ((payload as { usage?: unknown }).usage as Record<string, unknown> | undefined)
      : undefined;
  const clean = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const inputTokens = clean(usage?.prompt_tokens ?? usage?.input_tokens);
  const outputTokens = clean(usage?.completion_tokens ?? usage?.output_tokens);
  const rawTotal = clean(usage?.total_tokens);
  const totalTokens =
    rawTotal ??
    (inputTokens !== null || outputTokens !== null
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : null);
  return { inputTokens, outputTokens, totalTokens };
}

function isAbortOrTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

export class OpenAiCompatibleClient implements LlmClient {
  private readonly baseUrl: string;
  private readonly provider: LlmProviderId;
  private readonly defaultModel?: string;
  private readonly apiKey?: string;
  private readonly routes?: LlmRoutesTable;
  private readonly endpoints?: Partial<Record<LlmProviderId, OpenAiCompatibleEndpointConfig>>;
  private readonly nodeEnv?: string;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleClientOptions) {
    this.baseUrl = options.baseUrl;
    this.provider = options.provider ?? "gateway";
    this.defaultModel = options.model;
    this.apiKey = options.apiKey;
    this.routes = options.routes;
    this.endpoints = options.endpoints;
    this.nodeEnv = options.nodeEnv;
    this.maxRetries = options.maxRetries ?? 2;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 1_000;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.sleep =
      options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private resolveTargets(request: LlmCompleteRequest): LlmRouteTarget[] {
    const route = this.routes?.[request.task];
    if (route && this.routes) {
      return resolveFallbackChain(request.task, this.routes, {
        dataClass: request.tenantCtx.dataClass,
        nodeEnv: this.nodeEnv,
      });
    }

    const model = request.model ?? this.defaultModel;
    if (!model) {
      throw new Error(`No model specified for LLM task "${request.task}"`);
    }
    assertProviderAllowed(this.provider, request.tenantCtx.dataClass, this.nodeEnv);
    return [{ provider: this.provider, model, baseUrl: this.baseUrl }];
  }

  private retryDelayMs(error: unknown, attempt: number): number {
    if (error instanceof LlmHttpError && error.retryAfterMs !== null) {
      return Math.min(this.maxRetryDelayMs, Math.max(0, error.retryAfterMs));
    }
    const text = error instanceof Error ? error.message : String(error ?? "");
    const hinted = text.match(/try again in ([\d.]+)s/i);
    if (hinted) {
      return Math.min(this.maxRetryDelayMs, Math.ceil(Number.parseFloat(hinted[1]) * 1000) + 250);
    }
    return Math.min(this.maxRetryDelayMs, this.baseRetryDelayMs * 2 ** attempt);
  }

  private async callTarget(
    target: LlmRouteTarget,
    request: LlmCompleteRequest,
  ): Promise<LlmCompleteResponse> {
    // Re-check PHI policy immediately before every network call.
    assertProviderAllowed(target.provider, request.tenantCtx.dataClass, this.nodeEnv);

    const routeDefaults = this.routes?.[request.task];
    const endpoint = this.endpoints?.[target.provider];
    const targetBaseUrl = target.baseUrl ?? endpoint?.baseUrl ?? this.baseUrl;
    const targetApiKey = endpoint?.apiKey ?? this.apiKey;
    const url = buildCompletionsUrl(targetBaseUrl);

    const timeoutMs = request.timeoutMs ?? routeDefaults?.timeoutMs ?? this.defaultTimeoutMs;
    const maxTokens = request.maxTokens ?? routeDefaults?.maxTokens;
    const temperature = request.temperature ?? routeDefaults?.temperature ?? 0;

    const payload: Record<string, unknown> = {
      model: request.model ?? target.model,
      messages: request.messages,
      temperature,
    };
    if (maxTokens !== undefined) {
      payload.max_tokens = maxTokens;
    }
    if (request.seed !== undefined) {
      payload.seed = request.seed;
    }
    if (request.schema !== undefined) {
      const spec = normalizeSchemaSpec(request.schema);
      payload.response_format = {
        type: "json_schema",
        json_schema: {
          name: spec.name,
          schema: spec.schema,
          strict: spec.strict ?? true,
        },
      };
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (targetApiKey) {
      headers.authorization = `Bearer ${targetApiKey}`;
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeoutSignal])
      : timeoutSignal;

    const startedAt = Date.now();
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: "error",
        signal,
      });
    } catch (error) {
      if (request.signal?.aborted) {
        throw error;
      }
      if (isAbortOrTimeout(error) || timeoutSignal.aborted) {
        throw new LlmTimeoutError(target.provider, timeoutMs);
      }
      throw error;
    }

    if (!response.ok) {
      const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
      // Drain body safely without echoing or logging it (may contain prompt echoes).
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancellation failures.
      }
      throw new LlmHttpError(target.provider, response.status, retryAfterMs);
    }

    const json = (await response.json()) as {
      model?: unknown;
      choices?: unknown[];
      usage?: unknown;
    };
    const firstChoice = Array.isArray(json.choices) ? json.choices[0] : undefined;
    const finishReason =
      firstChoice && typeof firstChoice === "object"
        ? ((firstChoice as { finish_reason?: unknown }).finish_reason as string | null | undefined)
        : undefined;

    return {
      content: extractMessageContent(firstChoice),
      model:
        typeof json.model === "string" && json.model.trim() ? json.model : String(payload.model),
      provider: target.provider,
      usage: extractUsage(json),
      latencyMs: Math.max(0, Date.now() - startedAt),
      finishReason: finishReason ?? null,
    };
  }

  private async callTargetWithRetry(
    target: LlmRouteTarget,
    request: LlmCompleteRequest,
  ): Promise<LlmCompleteResponse> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.callTarget(target, request);
      } catch (error) {
        lastError = error;
        if (request.signal?.aborted) throw error;
        if (!isTransientGatewayError(error) || attempt === this.maxRetries) {
          throw error;
        }
        await this.sleep(this.retryDelayMs(error, attempt));
      }
    }
    throw lastError;
  }

  async complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse> {
    const chain = this.resolveTargets(request);
    let lastError: unknown;

    for (let index = 0; index < chain.length; index += 1) {
      const target = chain[index]!;
      try {
        const result = await this.callTargetWithRetry(target, request);
        return {
          ...result,
          usedFallback: index > 0,
        };
      } catch (error) {
        lastError = error;
        if (request.signal?.aborted) throw error;
        // Policy errors must never fall back silently.
        if (error instanceof Error && error.name === "DisallowedPhiProviderError") {
          throw error;
        }
        const canFallback =
          index < chain.length - 1 &&
          (isTransientGatewayError(error) || error instanceof LlmTimeoutError);
        if (!canFallback) {
          throw error;
        }
      }
    }

    throw lastError;
  }
}
