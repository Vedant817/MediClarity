// P8 T8.6 — ABDM Sandbox Adapter Skeleton & Mock Gateway.
//
// No direct environment reads: callers inject configuration (`AbdmAdapterConfig`),
// `fetch`, and a callback `signatureVerifier` hook. Live gateway endpoints and
// header contracts must be verified against the official ABDM Sandbox spec once
// HA-018 (ABDM sandbox registration) is completed.

import crypto from "node:crypto";
import { z } from "zod";

import {
  decryptHealthInfoPayload,
  encryptHealthInfoPayload,
  generateEcdhKeyPair,
  type AbdmEcdhKeyPair,
} from "./crypto.ts";
import type {
  AbdmCallbackPayload,
  AbdmConsentArtefact,
  AbdmConsentRequestInput,
  AbdmConsentRequestResult,
  AbdmConsentStatus,
  AbdmConsentStatusResult,
  AbdmGatewayClient,
  AbdmHealthInfoRequest,
  AbdmHealthInfoRequestAck,
  AbdmSignatureVerifier,
} from "./types.ts";

export type AbdmFetch = (input: string, init?: RequestInit) => Promise<Response>;

export class AbdmAdapterError extends Error {
  readonly code:
    | "INVALID_CONFIG"
    | "GATEWAY_ERROR"
    | "INVALID_RESPONSE"
    | "SIGNATURE_INVALID"
    | "CONSENT_NOT_GRANTED";
  readonly status?: number;

  constructor(
    code:
      | "INVALID_CONFIG"
      | "GATEWAY_ERROR"
      | "INVALID_RESPONSE"
      | "SIGNATURE_INVALID"
      | "CONSENT_NOT_GRANTED",
    message: string,
    status?: number,
  ) {
    super(message);
    this.name = "AbdmAdapterError";
    this.code = code;
    this.status = status;
  }
}

export type AbdmAdapterConfig = {
  gatewayBaseUrl: string;
  cmId: string;
  hiuId: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: AbdmFetch;
  signatureVerifier?: AbdmSignatureVerifier;
  timeoutMs?: number;
};

const consentStatusSchema = z.enum(["REQUESTED", "GRANTED", "DENIED", "REVOKED", "EXPIRED"]);

const consentStatusResultSchema = z.object({
  consentRequestId: z.string().min(1),
  status: consentStatusSchema,
  consentArtefactIds: z.array(z.string().min(1)),
  updatedAt: z.string().min(1),
});

const consentArtefactSchema = z.object({
  schemaVersion: z.string().min(1),
  consentId: z.string().min(1),
  status: consentStatusSchema,
  createdAt: z.string().min(1),
  purpose: z.object({
    code: z.string().min(1),
    text: z.string().min(1),
  }),
  patient: z.object({
    id: z.string().min(1),
  }),
  hip: z.object({
    id: z.string().min(1),
    name: z.string().optional(),
  }),
  hiu: z.object({
    id: z.string().min(1),
    name: z.string().optional(),
  }),
  consentManager: z.object({
    id: z.string().min(1),
  }),
  hiTypes: z.array(
    z.enum([
      "DiagnosticReport",
      "OPConsultation",
      "DischargeSummary",
      "Prescription",
      "ImmunizationRecord",
      "HealthDocumentRecord",
      "WellnessRecord",
    ]),
  ),
  permission: z.object({
    accessMode: z.enum(["VIEW", "STORE", "QUERY", "STREAM"]),
    dateRange: z.object({
      from: z.string().min(1),
      to: z.string().min(1),
    }),
    dataEraseAt: z.string().min(1),
  }),
  signature: z.string().optional(),
});

const keyMaterialSchema = z.object({
  cryptoAlg: z.literal("ECDH"),
  curve: z.literal("Curve25519"),
  dhPublicKey: z.object({
    expiry: z.string().min(1),
    parameters: z.string().min(1),
    keyValue: z.string().min(1),
  }),
  nonce: z.string().min(1),
});

const callbackPayloadSchema = z.object({
  pageNumber: z.number().int().min(0),
  pageCount: z.number().int().min(1),
  transactionId: z.string().min(1),
  entries: z
    .array(
      z.object({
        content: z.string().min(1),
        iv: z.string().min(1),
        authTag: z.string().min(1),
        media: z.literal("application/fhir+json"),
        checksum: z.string().optional(),
        careContextReference: z.string().min(1),
      }),
    )
    .max(500),
  keyMaterial: keyMaterialSchema,
});

function assertHttpsGatewayUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AbdmAdapterError("INVALID_CONFIG", "ABDM gatewayBaseUrl must be a valid URL");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new AbdmAdapterError(
      "INVALID_CONFIG",
      "ABDM gatewayBaseUrl must use HTTPS without embedded credentials",
    );
  }
  return url;
}

export class AbdmAdapter implements AbdmGatewayClient {
  private readonly baseUrl: string;
  private readonly cmId: string;
  private readonly hiuId: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchImpl: AbdmFetch;
  private readonly signatureVerifier?: AbdmSignatureVerifier;
  private readonly timeoutMs: number;

  constructor(config: AbdmAdapterConfig) {
    const parsedUrl = assertHttpsGatewayUrl(config.gatewayBaseUrl);
    if (
      !config.cmId.trim() ||
      !config.hiuId.trim() ||
      !config.clientId.trim() ||
      !config.clientSecret.trim()
    ) {
      throw new AbdmAdapterError(
        "INVALID_CONFIG",
        "cmId, hiuId, clientId, and clientSecret are required",
      );
    }
    this.baseUrl = parsedUrl.toString().replace(/\/+$/, "");
    this.cmId = config.cmId.trim();
    this.hiuId = config.hiuId.trim();
    this.clientId = config.clientId.trim();
    this.clientSecret = config.clientSecret.trim();
    this.fetchImpl = config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.signatureVerifier = config.signatureVerifier;
    this.timeoutMs = config.timeoutMs ?? 15_000;
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const requestId = crypto.randomUUID();
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-cm-id": this.cmId,
        "x-hiu-id": this.hiuId,
        "x-request-id": requestId,
        "x-client-id": this.clientId,
        authorization: `Bearer ${this.clientSecret}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new AbdmAdapterError(
        "GATEWAY_ERROR",
        `ABDM gateway returned HTTP ${response.status} for ${path}`,
        response.status,
      );
    }
    return (await response.json()) as T;
  }

  async requestConsent(input: AbdmConsentRequestInput): Promise<AbdmConsentRequestResult> {
    const requestId = crypto.randomUUID();
    const raw = await this.postJson<unknown>("/v0.5/consent-requests/init", {
      requestId,
      timestamp: new Date().toISOString(),
      hiuId: this.hiuId,
      consent: input,
    });
    const parsed = z
      .object({
        requestId: z.string().min(1),
        consentRequestId: z.string().min(1),
        status: z.literal("REQUESTED"),
        requestedAt: z.string().min(1),
      })
      .safeParse(raw);
    if (!parsed.success) {
      throw new AbdmAdapterError(
        "INVALID_RESPONSE",
        "Malformed consent-request response from ABDM",
      );
    }
    return parsed.data;
  }

  async getConsentStatus(consentRequestId: string): Promise<AbdmConsentStatusResult> {
    const raw = await this.postJson<unknown>("/v0.5/consent-requests/status", {
      requestId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      consentRequestId,
    });
    const parsed = consentStatusResultSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AbdmAdapterError("INVALID_RESPONSE", "Malformed consent-status response from ABDM");
    }
    return parsed.data;
  }

  async fetchConsentArtefact(consentId: string): Promise<AbdmConsentArtefact> {
    const raw = await this.postJson<unknown>("/v0.5/consents/fetch", {
      requestId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      consentId,
    });
    const parsed = consentArtefactSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AbdmAdapterError("INVALID_RESPONSE", "Malformed consent artefact from ABDM");
    }
    return parsed.data;
  }

  async requestHealthInfo(request: AbdmHealthInfoRequest): Promise<AbdmHealthInfoRequestAck> {
    const raw = await this.postJson<unknown>("/v0.5/health-information/cm/request", request);
    const parsed = z
      .object({
        requestId: z.string().min(1),
        transactionId: z.string().min(1),
        sessionStatus: z.enum(["REQUESTED", "ACKNOWLEDGED"]),
      })
      .safeParse(raw);
    if (!parsed.success) {
      throw new AbdmAdapterError("INVALID_RESPONSE", "Malformed health-info request ack from ABDM");
    }
    return parsed.data;
  }

  /**
   * Verify callback signature (fail-closed) and validate callback payload schema.
   */
  async verifyAndParseCallback(params: {
    rawBody: string;
    signatureHeader?: string;
    headers?: Record<string, string | undefined>;
  }): Promise<AbdmCallbackPayload> {
    if (!this.signatureVerifier) {
      throw new AbdmAdapterError(
        "SIGNATURE_INVALID",
        "No signatureVerifier configured; refusing unverified ABDM callback",
      );
    }
    const verified = await this.signatureVerifier({
      rawBody: params.rawBody,
      signatureHeader: params.signatureHeader,
      headers: params.headers,
    });
    if (!verified) {
      throw new AbdmAdapterError("SIGNATURE_INVALID", "ABDM callback signature check failed");
    }

    let json: unknown;
    try {
      json = JSON.parse(params.rawBody);
    } catch {
      throw new AbdmAdapterError("INVALID_RESPONSE", "ABDM callback body is not valid JSON");
    }

    const parsed = callbackPayloadSchema.safeParse(json);
    if (!parsed.success) {
      throw new AbdmAdapterError("INVALID_RESPONSE", "ABDM callback payload failed schema check");
    }
    return parsed.data;
  }

  decryptCallbackEntries(params: {
    payload: AbdmCallbackPayload;
    receiverKeyPair: AbdmEcdhKeyPair;
  }): Array<{ careContextReference: string; fhirBundleJson: string }> {
    const { payload, receiverKeyPair } = params;
    return payload.entries.map((entry) => ({
      careContextReference: entry.careContextReference,
      fhirBundleJson: decryptHealthInfoPayload({
        ciphertextB64: entry.content,
        ivB64: entry.iv,
        authTagB64: entry.authTag,
        receiverPrivateKey: receiverKeyPair.privateKey,
        receiverNonce: receiverKeyPair.nonce,
        senderPublicKey: payload.keyMaterial.dhPublicKey.keyValue,
        senderNonce: payload.keyMaterial.nonce,
        aad: payload.transactionId,
      }),
    }));
  }
}

type StoredConsentRequest = {
  consentRequestId: string;
  input: AbdmConsentRequestInput;
  status: AbdmConsentStatus;
  consentArtefactIds: string[];
  updatedAt: string;
};

/**
 * In-memory deterministic ABDM Consent Manager + HIP mock for offline unit tests.
 */
export class MockAbdmGateway implements AbdmGatewayClient {
  private readonly cmId: string;
  private readonly hiuId: string;
  private readonly hipId: string;
  private readonly requests = new Map<string, StoredConsentRequest>();
  private readonly artefacts = new Map<string, AbdmConsentArtefact>();
  private readonly healthInfoTransactions = new Map<string, AbdmHealthInfoRequest>();

  constructor(options?: { cmId?: string; hiuId?: string; hipId?: string }) {
    this.cmId = options?.cmId ?? "sbx";
    this.hiuId = options?.hiuId ?? "mediclarity-hiu-sbx";
    this.hipId = options?.hipId ?? "sample-lab-hip-sbx";
  }

  async requestConsent(input: AbdmConsentRequestInput): Promise<AbdmConsentRequestResult> {
    const requestId = crypto.randomUUID();
    const consentRequestId = `cr-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.requests.set(consentRequestId, {
      consentRequestId,
      input,
      status: "REQUESTED",
      consentArtefactIds: [],
      updatedAt: now,
    });
    return {
      requestId,
      consentRequestId,
      status: "REQUESTED",
      requestedAt: now,
    };
  }

  setConsentDecision(consentRequestId: string, decision: AbdmConsentStatus): string[] {
    const record = this.requests.get(consentRequestId);
    if (!record) {
      throw new AbdmAdapterError(
        "GATEWAY_ERROR",
        `Unknown consentRequestId: ${consentRequestId}`,
        404,
      );
    }
    record.status = decision;
    record.updatedAt = new Date().toISOString();

    if (decision === "GRANTED" && record.consentArtefactIds.length === 0) {
      const consentId = `artefact-${crypto.randomUUID()}`;
      const artefact: AbdmConsentArtefact = {
        schemaVersion: "1.0",
        consentId,
        status: "GRANTED",
        createdAt: record.updatedAt,
        purpose: {
          code: record.input.purposeCode,
          text: record.input.purposeText,
        },
        patient: { id: record.input.patientAbhaAddress },
        hip: { id: record.input.hipId ?? this.hipId, name: "Synthetic Diagnostic Lab" },
        hiu: { id: this.hiuId, name: "MediClarity" },
        consentManager: { id: this.cmId },
        hiTypes: record.input.hiTypes,
        permission: {
          accessMode: record.input.permission.accessMode,
          dateRange: record.input.permission.dateRange,
          dataEraseAt: record.input.permission.dataEraseAt,
        },
      };
      this.artefacts.set(consentId, artefact);
      record.consentArtefactIds.push(consentId);
    } else if (decision === "REVOKED" || decision === "EXPIRED") {
      for (const id of record.consentArtefactIds) {
        const existing = this.artefacts.get(id);
        if (existing) existing.status = decision;
      }
    }
    return [...record.consentArtefactIds];
  }

  async getConsentStatus(consentRequestId: string): Promise<AbdmConsentStatusResult> {
    const record = this.requests.get(consentRequestId);
    if (!record) {
      throw new AbdmAdapterError(
        "GATEWAY_ERROR",
        `Unknown consentRequestId: ${consentRequestId}`,
        404,
      );
    }
    return {
      consentRequestId,
      status: record.status,
      consentArtefactIds: [...record.consentArtefactIds],
      updatedAt: record.updatedAt,
    };
  }

  async fetchConsentArtefact(consentId: string): Promise<AbdmConsentArtefact> {
    const artefact = this.artefacts.get(consentId);
    if (!artefact) {
      throw new AbdmAdapterError("GATEWAY_ERROR", `Unknown consentId: ${consentId}`, 404);
    }
    return artefact;
  }

  async requestHealthInfo(request: AbdmHealthInfoRequest): Promise<AbdmHealthInfoRequestAck> {
    const artefact = this.artefacts.get(request.consent.id);
    if (!artefact || artefact.status !== "GRANTED") {
      throw new AbdmAdapterError(
        "CONSENT_NOT_GRANTED",
        "Consent artefact is missing or not in GRANTED state",
        403,
      );
    }
    const transactionId = `txn-${crypto.randomUUID()}`;
    this.healthInfoTransactions.set(transactionId, request);
    return {
      requestId: request.requestId,
      transactionId,
      sessionStatus: "ACKNOWLEDGED",
    };
  }

  /**
   * Simulate the HIP encrypting a synthetic FHIR DiagnosticReport bundle and
   * pushing it to the HIU's `dataPushUrl` callback.
   */
  buildEncryptedCallback(params: {
    transactionId: string;
    fhirBundleJson: string;
    careContextReference?: string;
    senderKeyPair?: AbdmEcdhKeyPair;
  }): AbdmCallbackPayload {
    const req = this.healthInfoTransactions.get(params.transactionId);
    if (!req) {
      throw new AbdmAdapterError(
        "GATEWAY_ERROR",
        `Unknown transactionId: ${params.transactionId}`,
        404,
      );
    }
    const senderKeyPair = params.senderKeyPair ?? generateEcdhKeyPair();
    const encrypted = encryptHealthInfoPayload({
      plaintext: params.fhirBundleJson,
      senderKeyPair,
      receiverPublicKey: req.keyMaterial.dhPublicKey.keyValue,
      receiverNonce: req.keyMaterial.nonce,
      aad: params.transactionId,
    });

    return {
      pageNumber: 0,
      pageCount: 1,
      transactionId: params.transactionId,
      entries: [
        {
          content: encrypted.ciphertextB64,
          iv: encrypted.ivB64,
          authTag: encrypted.authTagB64,
          media: "application/fhir+json",
          careContextReference: params.careContextReference ?? "lab-report-001",
        },
      ],
      keyMaterial: {
        cryptoAlg: "ECDH",
        curve: "Curve25519",
        dhPublicKey: {
          expiry: new Date(Date.now() + 3600_000).toISOString(),
          parameters: "Curve25519/32byte random key",
          keyValue: senderKeyPair.publicKey,
        },
        nonce: senderKeyPair.nonce,
      },
    };
  }

  /** Returns an injectable `fetch` backed by this mock gateway. */
  createFetch(): AbdmFetch {
    return async (input: string, init?: RequestInit): Promise<Response> => {
      const url = new URL(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      try {
        if (url.pathname.endsWith("/consent-requests/init")) {
          const res = await this.requestConsent(body.consent);
          return new Response(JSON.stringify(res), { status: 202 });
        }
        if (url.pathname.endsWith("/consent-requests/status")) {
          const res = await this.getConsentStatus(body.consentRequestId);
          return new Response(JSON.stringify(res), { status: 200 });
        }
        if (url.pathname.endsWith("/consents/fetch")) {
          const res = await this.fetchConsentArtefact(body.consentId);
          return new Response(JSON.stringify(res), { status: 200 });
        }
        if (url.pathname.endsWith("/health-information/cm/request")) {
          const res = await this.requestHealthInfo(body);
          return new Response(JSON.stringify(res), { status: 202 });
        }
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      } catch (err) {
        if (err instanceof AbdmAdapterError) {
          return new Response(JSON.stringify({ error: err.message, code: err.code }), {
            status: err.status ?? 400,
          });
        }
        throw err;
      }
    };
  }
}
