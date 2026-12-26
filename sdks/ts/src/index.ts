// P7 T7.8: zero-dependency TypeScript SDK for the MediClarity Lab API.
// Matches endpoints and X-MediClarity-Signature HMAC-SHA256 format in src/lib/lab-jobs.ts.
import { createHmac, timingSafeEqual } from "node:crypto";

export interface MediClarityClientOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface StructureDocumentInput {
  readonly documentUrl: string;
  readonly sourceLab?: string;
  readonly sourceCountry?: string;
  readonly reportDate?: string;
  readonly idempotencyKey?: string;
}

export interface CreateJobInput extends StructureDocumentInput {
  readonly callbackUrl?: string;
}

export class MediClarityApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "MediClarityApiError";
    this.status = status;
    this.body = body;
  }
}

export class MediClarityClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: MediClarityClientOptions) {
    if (!options.baseUrl) throw new Error("baseUrl is required");
    if (!options.apiKey) throw new Error("apiKey is required");
    const parsed = new URL(options.baseUrl);
    const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
      throw new Error("baseUrl must use HTTPS outside localhost");
    }
    this.baseUrl = parsed.toString().replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<T> {
    const headers: Record<string, string> = { "x-api-key": this.apiKey };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) {
      const msg =
        typeof parsed?.error === "string"
          ? parsed.error
          : `MediClarity API request failed (${response.status})`;
      throw new MediClarityApiError(response.status, msg, parsed);
    }
    return parsed as T;
  }

  async structure<T = Record<string, unknown>>(input: StructureDocumentInput): Promise<T> {
    const { idempotencyKey, ...payload } = input;
    return this.request<T>("POST", "/api/v1/structure", payload, idempotencyKey);
  }

  async createJob<T = Record<string, unknown>>(input: CreateJobInput): Promise<T> {
    const { idempotencyKey, ...payload } = input;
    return this.request<T>("POST", "/api/v1/jobs", payload, idempotencyKey);
  }

  async getJob<T = Record<string, unknown>>(jobId: string): Promise<T> {
    if (!jobId || !/^[A-Za-z0-9_-]+$/.test(jobId)) {
      throw new Error("Invalid jobId");
    }
    return this.request<T>("GET", `/api/v1/jobs/${encodeURIComponent(jobId)}`);
  }

  async getOpenApi<T = Record<string, unknown>>(): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}/api/v1/openapi.json`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new MediClarityApiError(response.status, "Failed to load OpenAPI spec", null);
    }
    return (await response.json()) as T;
  }
}

/**
 * Verifies an outbound Lab API webhook signature (`X-MediClarity-Signature: sha256=<hex>`
 * over `<timestamp>.<rawBody>`) using constant-time comparison.
 */
export function verifyWebhookSignature(input: {
  rawBody: string;
  signatureHeader: string | null | undefined;
  timestampHeader: string | null | undefined;
  secret: string;
  maxSkewSeconds?: number;
  nowMs?: number;
}): boolean {
  const { rawBody, signatureHeader, timestampHeader, secret } = input;
  if (!signatureHeader || !timestampHeader || !secret) return false;
  if (!/^\d{10}$/.test(timestampHeader)) return false;
  const maxSkew = input.maxSkewSeconds ?? 300;
  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - Number(timestampHeader)) > maxSkew) return false;

  const match = /^sha256=([a-f0-9]{64})$/.exec(signatureHeader.trim());
  if (!match) return false;
  const expectedHex = createHmac("sha256", secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest("hex");
  const actualBuf = Buffer.from(match[1], "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}
