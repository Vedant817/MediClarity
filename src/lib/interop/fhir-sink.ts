// P8 T8.4 — InteropSink adapters for generic FHIR R4 servers & Medplum.
//
// Zero direct environment variable reads: callers inject configuration, `fetch`, and
// OAuth/bearer credentials.
//
// Security & safety invariants:
// - HTTPS is required for all non-localhost endpoints (and for ALL endpoints
//   when `requireHttps: true` is set in production mode).
// - Embedded URL credentials (`https://user:pass@...`) and HTTP redirects
//   (`redirect: "error"`) are refused to prevent credential leakage and SSRF.
// - Zero credentials or PHI appear in error messages or logs: upstream error
//   responses report HTTP status and safe OperationOutcome issue codes only.

import { z } from "zod";

import type { FhirBundle, FhirBundleEntry } from "./fhir-bundle.ts";

export type FhirFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type InteropSendOptions = {
  idempotencyKey?: string;
  requestId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type InteropSendResult =
  | { ok: true; idMap?: Record<string, string> }
  | { ok: false; status?: number; error: string };

export interface InteropSink {
  readonly name: string;
  sendBundle(bundle: FhirBundle, opts?: InteropSendOptions): Promise<InteropSendResult>;
}

export class FhirSinkConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FhirSinkConfigError";
  }
}

export type FhirServerSinkConfig = {
  baseUrl: string;
  name?: string;
  getAccessToken?: () => Promise<string> | string;
  fetchImpl?: FhirFetch;
  timeoutMs?: number;
  /** When true (production mode), rejects HTTP even on localhost. */
  requireHttps?: boolean;
  headers?: Record<string, string>;
};

export type MedplumSinkConfig = {
  baseUrl: string;
  enabled: boolean;
  clientId?: string;
  clientSecret?: string;
  scope?: string;
  tokenPath?: string;
  fhirBasePath?: string;
  fetchImpl?: FhirFetch;
  timeoutMs?: number;
  /** When true (production mode), rejects HTTP even on localhost. */
  requireHttps?: boolean;
};

const DEFAULT_TIMEOUT_MS = 15_000;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().finite().positive().optional(),
});

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function assertSinkBaseUrl(rawUrl: string, requireHttps: boolean): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new FhirSinkConfigError("FHIR sink baseUrl must be a valid URL");
  }

  if (url.username || url.password) {
    throw new FhirSinkConfigError("FHIR sink baseUrl must not include embedded credentials");
  }

  const loopback = isLoopbackHost(url.hostname);
  if (requireHttps) {
    if (url.protocol !== "https:") {
      throw new FhirSinkConfigError("FHIR sink baseUrl must use HTTPS in production mode");
    }
  } else if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new FhirSinkConfigError("FHIR sink baseUrl must use HTTPS outside localhost");
  }

  return url.toString().replace(/\/+$/, "");
}

function buildRequestSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  return externalSignal.aborted ? externalSignal : timeoutSignal;
}

function toTransactionBundle(bundle: FhirBundle): FhirBundle {
  const entries: FhirBundleEntry[] = bundle.entry.map((entry) => ({
    ...entry,
    request: entry.request ?? {
      method: "POST",
      url: entry.resource.resourceType,
    },
  }));
  return {
    ...bundle,
    type: "transaction",
    entry: entries,
  };
}

function extractIdMap(
  sentEntries: FhirBundleEntry[],
  responsePayload: unknown,
): Record<string, string> | undefined {
  if (!responsePayload || typeof responsePayload !== "object" || Array.isArray(responsePayload)) {
    return undefined;
  }
  const resp = responsePayload as Record<string, unknown>;
  if (resp.resourceType !== "Bundle" || !Array.isArray(resp.entry)) {
    return undefined;
  }

  const idMap: Record<string, string> = {};
  for (let i = 0; i < resp.entry.length && i < sentEntries.length; i += 1) {
    const respEntry = resp.entry[i];
    if (!respEntry || typeof respEntry !== "object" || Array.isArray(respEntry)) continue;
    const entryObj = respEntry as Record<string, unknown>;

    const sourceKey =
      sentEntries[i].fullUrl ||
      (sentEntries[i].resource.id
        ? `${sentEntries[i].resource.resourceType}/${sentEntries[i].resource.id}`
        : undefined);
    if (!sourceKey) continue;

    const responseMeta = entryObj.response as Record<string, unknown> | undefined;
    const location =
      responseMeta && typeof responseMeta.location === "string"
        ? responseMeta.location.trim()
        : "";
    if (location) {
      idMap[sourceKey] = location;
      continue;
    }

    const resObj = entryObj.resource as Record<string, unknown> | undefined;
    if (
      resObj &&
      typeof resObj.resourceType === "string" &&
      typeof resObj.id === "string" &&
      resObj.id.trim()
    ) {
      idMap[sourceKey] = `${resObj.resourceType}/${resObj.id.trim()}`;
    }
  }

  return Object.keys(idMap).length > 0 ? idMap : undefined;
}

async function readSafeOutcomeSummary(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `FHIR server rejected transaction with HTTP ${response.status}`;
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (parsed?.resourceType === "OperationOutcome" && Array.isArray(parsed.issue)) {
      const codes = parsed.issue
        .map((issue) =>
          issue && typeof issue === "object"
            ? (issue as Record<string, unknown>).code
            : undefined,
        )
        .filter((code): code is string => typeof code === "string" && /^[a-z0-9-]+$/i.test(code))
        .slice(0, 5);
      if (codes.length > 0) {
        return `FHIR server rejected transaction with HTTP ${response.status} (OperationOutcome: ${codes.join(", ")})`;
      }
    }
  } catch {
    // Ignore non-JSON error bodies so upstream payloads/PHI never leak into error strings.
  }
  return `FHIR server rejected transaction with HTTP ${response.status}`;
}

async function postTransactionBundle(params: {
  endpointUrl: string;
  bundle: FhirBundle;
  fetchImpl: FhirFetch;
  timeoutMs: number;
  bearerToken?: string;
  extraHeaders?: Record<string, string>;
  opts?: InteropSendOptions;
}): Promise<InteropSendResult> {
  const { bundle, endpointUrl, fetchImpl, timeoutMs, bearerToken, extraHeaders, opts } = params;

  if (!bundle || bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    return { ok: false, error: "Invalid FHIR Bundle payload" };
  }

  const txBundle = toTransactionBundle(bundle);
  const headers: Record<string, string> = {
    "content-type": "application/fhir+json",
    accept: "application/fhir+json",
    ...(extraHeaders ?? {}),
  };
  if (bearerToken) {
    headers.authorization = `Bearer ${bearerToken}`;
  }
  if (opts?.idempotencyKey) {
    headers["idempotency-key"] = opts.idempotencyKey;
  }
  if (opts?.requestId) {
    headers["x-request-id"] = opts.requestId;
  }

  const effectiveTimeout = opts?.timeoutMs ?? timeoutMs;
  const signal = buildRequestSignal(effectiveTimeout, opts?.signal);

  let response: Response;
  try {
    response = await fetchImpl(endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(txBundle),
      redirect: "error",
      signal,
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      error: isTimeout
        ? "FHIR transaction request timed out or was aborted"
        : "FHIR transaction network request failed",
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: await readSafeOutcomeSummary(response),
    };
  }

  try {
    const bodyText = await response.text();
    if (!bodyText.trim()) {
      return { ok: true };
    }
    const json = JSON.parse(bodyText) as unknown;
    const idMap = extractIdMap(txBundle.entry, json);
    return idMap ? { ok: true, idMap } : { ok: true };
  } catch {
    return { ok: true };
  }
}

export class FhirServerSink implements InteropSink {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly getAccessToken?: () => Promise<string> | string;
  private readonly fetchImpl: FhirFetch;
  private readonly timeoutMs: number;
  private readonly headers?: Record<string, string>;

  constructor(config: FhirServerSinkConfig) {
    this.name = config.name ?? "fhir-server";
    this.baseUrl = assertSinkBaseUrl(config.baseUrl, config.requireHttps ?? false);
    this.getAccessToken = config.getAccessToken;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.headers = config.headers;
  }

  async sendBundle(bundle: FhirBundle, opts?: InteropSendOptions): Promise<InteropSendResult> {
    let token: string | undefined;
    if (this.getAccessToken) {
      try {
        const resolved = await this.getAccessToken();
        if (!resolved || !resolved.trim()) {
          return { ok: false, error: "Bearer token provider returned an empty token" };
        }
        token = resolved.trim();
      } catch {
        return { ok: false, error: "Failed to acquire bearer access token" };
      }
    }

    return postTransactionBundle({
      endpointUrl: this.baseUrl,
      bundle,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      bearerToken: token,
      extraHeaders: this.headers,
      opts,
    });
  }
}

export class MedplumSink implements InteropSink {
  readonly name = "medplum";
  private readonly enabled: boolean;
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly scope?: string;
  private readonly tokenPath: string;
  private readonly fhirBasePath: string;
  private readonly fetchImpl: FhirFetch;
  private readonly timeoutMs: number;

  private cachedToken?: { accessToken: string; expiresAtMs: number };

  constructor(config: MedplumSinkConfig) {
    this.enabled = config.enabled;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.scope = config.scope?.trim() || undefined;
    this.tokenPath = (config.tokenPath ?? "/oauth2/token").replace(/^\/?/, "/");
    this.fhirBasePath = (config.fhirBasePath ?? "/fhir/R4").replace(/^\/?/, "/").replace(/\/+$/, "");

    if (!this.enabled) {
      this.baseUrl = config.baseUrl;
      this.clientId = "";
      this.clientSecret = "";
      return;
    }

    this.baseUrl = assertSinkBaseUrl(config.baseUrl, config.requireHttps ?? false);
    const clientId = config.clientId?.trim() ?? "";
    const clientSecret = config.clientSecret?.trim() ?? "";
    if (!clientId || !clientSecret) {
      throw new FhirSinkConfigError(
        "MedplumSink requires clientId and clientSecret when enabled",
      );
    }
    this.clientId = clientId;
    this.clientSecret = clientSecret;
  }

  private async fetchClientToken(opts?: InteropSendOptions): Promise<
    { ok: true; token: string } | { ok: false; status?: number; error: string }
  > {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs) {
      return { ok: true, token: this.cachedToken.accessToken };
    }

    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    if (this.scope) {
      form.set("scope", this.scope);
    }

    const signal = buildRequestSignal(opts?.timeoutMs ?? this.timeoutMs, opts?.signal);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${this.tokenPath}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: form.toString(),
        redirect: "error",
        signal,
      });
    } catch (error) {
      const isTimeout =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return {
        ok: false,
        error: isTimeout
          ? "Medplum OAuth2 token request timed out or was aborted"
          : "Medplum OAuth2 token request failed",
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `Medplum OAuth2 token exchange failed with HTTP ${response.status}`,
      };
    }

    let parsedBody: unknown;
    try {
      parsedBody = await response.json();
    } catch {
      return { ok: false, error: "Medplum OAuth2 token response was not valid JSON" };
    }

    const validated = tokenResponseSchema.safeParse(parsedBody);
    if (!validated.success) {
      return { ok: false, error: "Medplum OAuth2 token response was missing access_token" };
    }

    const ttlSeconds = validated.data.expires_in ?? 3600;
    const refreshMarginMs = Math.min(30_000, Math.floor((ttlSeconds * 1000) / 2));
    this.cachedToken = {
      accessToken: validated.data.access_token,
      expiresAtMs: Date.now() + ttlSeconds * 1000 - refreshMarginMs,
    };

    return { ok: true, token: validated.data.access_token };
  }

  async sendBundle(bundle: FhirBundle, opts?: InteropSendOptions): Promise<InteropSendResult> {
    if (!this.enabled) {
      return { ok: false, error: "MedplumSink is disabled by feature flag" };
    }

    const tokenResult = await this.fetchClientToken(opts);
    if (!tokenResult.ok) {
      return {
        ok: false,
        ...(tokenResult.status !== undefined ? { status: tokenResult.status } : {}),
        error: tokenResult.error,
      };
    }

    const result = await postTransactionBundle({
      endpointUrl: `${this.baseUrl}${this.fhirBasePath}`,
      bundle,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      bearerToken: tokenResult.token,
      opts,
    });

    if (!result.ok && result.status === 401) {
      this.cachedToken = undefined;
    }

    return result;
  }
}
