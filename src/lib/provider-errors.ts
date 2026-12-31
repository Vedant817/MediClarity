/**
 * B02 typed provider errors: every external adapter (LLM, OCR,
 * storage, email) classifies failures into one taxonomy so callers
 * retry only what can succeed on retry, and users see an honest
 * retryable-vs-fixable distinction. Classification is heuristic over
 * status/code/message — providers do not share an error contract.
 */

export type ProviderErrorKind =
  | "timeout"
  | "rate-limited"
  | "consent-denied"
  | "invalid-payload"
  | "unsupported-content"
  | "storage-unavailable"
  | "unavailable"
  | "unknown";

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly provider?: string;
  readonly status?: number;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    options: { provider?: string; status?: number; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    this.provider = options.provider;
    this.status = options.status;
    this.retryable = options.retryable ?? defaultRetryable(kind);
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function defaultRetryable(kind: ProviderErrorKind): boolean {
  return kind === "timeout" || kind === "rate-limited" || kind === "unavailable";
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  const raw = candidate.status ?? candidate.statusCode ?? candidate.code;
  return typeof raw === "number" ? raw : undefined;
}

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const candidate = error as { message?: unknown; code?: unknown };
    return String(candidate.message ?? candidate.code ?? "");
  }
  return String(error ?? "");
}

/**
 * Classify any provider failure. Retryable kinds are exactly the
 * transient ones (timeout / rate-limited / unavailable); everything
 * else needs a changed request, a fix, or a human — retrying the
 * same call cannot help and must not burn quota.
 */
export function classifyProviderError(error: unknown, provider?: string): ProviderError {
  if (error instanceof ProviderError) return error;
  const status = statusOf(error);
  const message = messageOf(error);
  const code =
    error && typeof error === "object" ? String((error as { code?: unknown }).code ?? "") : "";

  const make = (kind: ProviderErrorKind, retryable?: boolean) =>
    new ProviderError(kind, message || "Provider request failed", {
      provider,
      status,
      retryable,
      cause: error,
    });

  if (code === "AI_PROVIDER_KILLED" || /AI_PROVIDER_KILLED/.test(message)) {
    return make("unavailable", false);
  }
  if (/consent/i.test(message) || code === "CONSENT_DENIED") {
    return make("consent-denied", false);
  }
  if (status === 429 || code === "rate_limit_exceeded" || /429|rate limit/i.test(message)) {
    return make("rate-limited");
  }
  if (status === 402) {
    // Quota/budget exhausted: retrying immediately cannot succeed.
    return make("rate-limited", false);
  }
  if (
    status === 408 ||
    status === 504 ||
    /timeout|timed out|ETIMEDOUT/i.test(message) ||
    code === "ETIMEDOUT"
  ) {
    return make("timeout");
  }
  if (status === 415 || /unsupported|not supported|invalid file type/i.test(message)) {
    return make("unsupported-content", false);
  }
  if (
    status === 400 ||
    status === 422 ||
    /invalid (payload|request|argument)|validation/i.test(message)
  ) {
    return make("invalid-payload", false);
  }
  if (/storage|s3|bucket|cloudinary/i.test(message) && status === undefined) {
    return make("storage-unavailable", false);
  }
  if (
    status === 425 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    /overload|temporar|service unavailable|bad gateway|internal error|fetch failed|socket hang up|ECONNRESET|EAI_AGAIN|network/i.test(
      message,
    ) ||
    code === "ECONNRESET" ||
    code === "EAI_AGAIN"
  ) {
    return make("unavailable");
  }
  // Config-shaped failures (missing keys) land here by design:
  // retrying cannot fix configuration, and callers surface config
  // errors at startup instead.
  return make("unknown", false);
}
