// T2.3 — KMS provider abstraction and implementations:
//   1. LocalKms (dev/test only; refuses NODE_ENV === "production").
//   2. VaultTransitKms (HashiCorp Vault / OpenBao Transit HTTP API).
//   3. AwsKms (injectable minimal client interface; the real
//      `@aws-sdk/client-kms` adapter lives in ./aws-kms-adapter.ts).
//
// All environment reads go through `serverEnv` from `src/lib/env.ts`.
// No key material, tokens, or plaintext DEKs are logged or included in errors.

import { serverEnv } from "../../lib/env.ts";
import { createAwsKmsClientLikeFromEnv } from "./aws-kms-adapter.ts";
import type { AwsKmsCommandSender } from "./aws-kms-adapter.ts";
import { constantTimeEqual } from "./blind-index.ts";
import { decryptAes256Gcm, encryptAes256Gcm } from "./cipher.ts";
import { decodeBase64UrlStrict, encodeBase64Url } from "./format.ts";
import {
  AUTH_TAG_BYTE_LENGTH,
  CryptoError,
  DEFAULT_VAULT_TIMEOUT_MS,
  DEK_BYTE_LENGTH,
  NONCE_BYTE_LENGTH,
  zeroize,
} from "./types.ts";
import type { KmsContext, KmsProvider } from "./types.ts";

const LOCAL_WRAP_PREFIX = "local-v1";
const AWS_WRAP_PREFIX = "aws-kms-v1";
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function assertValidDek(dek: Uint8Array, label: string): void {
  if (dek.byteLength !== DEK_BYTE_LENGTH) {
    throw new CryptoError("INVALID_KEY", `${label} must be ${DEK_BYTE_LENGTH} bytes`);
  }
}

function serializeKmsContext(context?: KmsContext): Record<string, string> {
  const out: Record<string, string> = {};
  if (!context) return out;
  if (context.orgId !== undefined) out.orgId = context.orgId;
  if (context.dekVersion !== undefined) out.dekVersion = String(context.dekVersion);
  if (context.purpose !== undefined) out.purpose = context.purpose;
  return out;
}

function canonicalContextBuffer(kekId: string, context?: KmsContext): Buffer {
  const entries = Object.entries(serializeKmsContext(context)).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return Buffer.from(JSON.stringify({ kekId, context: entries }), "utf8");
}

function decodeStrictStandardBase64(value: string, label: string): Buffer {
  if (typeof value !== "string" || value.length === 0 || !STRICT_BASE64_RE.test(value)) {
    throw new CryptoError("KMS_ERROR", `Invalid base64 encoding for ${label}`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) {
    throw new CryptoError("KMS_ERROR", `Non-canonical base64 encoding for ${label}`);
  }
  return bytes;
}

function parseMasterKey(raw: string | Uint8Array): Buffer {
  if (typeof raw !== "string") {
    if (raw.byteLength !== DEK_BYTE_LENGTH) {
      throw new CryptoError(
        "INVALID_MASTER_KEY",
        `LocalKms master key must be exactly ${DEK_BYTE_LENGTH} bytes`,
      );
    }
    return Buffer.from(raw);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CryptoError("INVALID_MASTER_KEY", "LOCAL_KMS_MASTER_KEY is empty");
  }
  if (HEX_64_RE.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  if (/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    try {
      const bytes = decodeBase64UrlStrict(trimmed, "masterKey");
      if (bytes.byteLength === DEK_BYTE_LENGTH) return bytes;
    } catch {
      throw new CryptoError(
        "INVALID_MASTER_KEY",
        `LOCAL_KMS_MASTER_KEY must be a ${DEK_BYTE_LENGTH}-byte hex, base64, or base64url key`,
      );
    }
  } else if (STRICT_BASE64_RE.test(trimmed)) {
    const bytes = Buffer.from(trimmed, "base64");
    if (bytes.toString("base64") === trimmed && bytes.byteLength === DEK_BYTE_LENGTH) {
      return bytes;
    }
  }
  throw new CryptoError(
    "INVALID_MASTER_KEY",
    `LOCAL_KMS_MASTER_KEY must be a ${DEK_BYTE_LENGTH}-byte hex, base64, or base64url key`,
  );
}

function readNodeEnv(): string {
  return serverEnv.NODE_ENV;
}

function assertLocalAllowed(explicitNodeEnv?: string): void {
  if (readNodeEnv() === "production" || explicitNodeEnv === "production") {
    throw new CryptoError(
      "PRODUCTION_REFUSED",
      "LocalKms is forbidden in production; configure VaultTransitKms or AwsKms",
    );
  }
}

export interface LocalKmsOptions {
  masterKey?: string | Uint8Array;
  keyId?: string;
  /** Optional override for tests verifying production refusal behavior. */
  nodeEnv?: string;
}

/**
 * Development and test KMS backed by an in-memory 256-bit master key.
 * Refuses construction and every wrap/unwrap call when NODE_ENV is production.
 */
export class LocalKms implements KmsProvider {
  readonly keyId: string;
  private readonly masterKey: Buffer;
  private readonly explicitNodeEnv?: string;

  constructor(options: LocalKmsOptions = {}) {
    this.explicitNodeEnv = options.nodeEnv;
    assertLocalAllowed(this.explicitNodeEnv);
    const source = options.masterKey ?? serverEnv.LOCAL_KMS_MASTER_KEY;
    if (!source) {
      throw new CryptoError(
        "KMS_CONFIG_ERROR",
        "LOCAL_KMS_MASTER_KEY is required when using LocalKms",
      );
    }
    this.masterKey = parseMasterKey(source);
    this.keyId = options.keyId ?? "local-v1";
    if (this.keyId.trim().length === 0) {
      throw new CryptoError("KMS_CONFIG_ERROR", "LocalKms keyId must be non-empty");
    }
  }

  async wrap(plaintextDek: Uint8Array, context?: KmsContext): Promise<string> {
    assertLocalAllowed(this.explicitNodeEnv);
    assertValidDek(plaintextDek, "DEK");
    const aad = canonicalContextBuffer(this.keyId, context);
    const { nonce, ciphertext, tag } = encryptAes256Gcm({
      key: this.masterKey,
      plaintext: plaintextDek,
      aad,
    });
    return [
      LOCAL_WRAP_PREFIX,
      encodeBase64Url(nonce),
      encodeBase64Url(ciphertext),
      encodeBase64Url(tag),
    ].join(".");
  }

  async unwrap(wrappedDek: string, kekId: string, context?: KmsContext): Promise<Uint8Array> {
    assertLocalAllowed(this.explicitNodeEnv);
    if (!constantTimeEqual(kekId, this.keyId)) {
      throw new CryptoError("KEK_MISMATCH", "Wrapped DEK kekId does not match LocalKms keyId");
    }
    if (typeof wrappedDek !== "string") {
      throw new CryptoError("MALFORMED_CIPHERTEXT", "Wrapped DEK must be a string");
    }
    const parts = wrappedDek.split(".");
    if (parts.length !== 4 || parts[0] !== LOCAL_WRAP_PREFIX) {
      throw new CryptoError("MALFORMED_CIPHERTEXT", "Invalid LocalKms wrapped DEK format");
    }
    const nonce = decodeBase64UrlStrict(parts[1], "wrappedNonce");
    const ciphertext = decodeBase64UrlStrict(parts[2], "wrappedCiphertext");
    const tag = decodeBase64UrlStrict(parts[3], "wrappedTag");
    if (nonce.byteLength !== NONCE_BYTE_LENGTH || tag.byteLength !== AUTH_TAG_BYTE_LENGTH) {
      throw new CryptoError("MALFORMED_CIPHERTEXT", "Invalid LocalKms wrapped DEK segment length");
    }
    const aad = canonicalContextBuffer(this.keyId, context);
    const dek = decryptAes256Gcm({ key: this.masterKey, nonce, ciphertext, tag, aad });
    if (dek.byteLength !== DEK_BYTE_LENGTH) {
      zeroize(dek);
      throw new CryptoError("DECRYPT_FAILED", "Unwrapped DEK has invalid length");
    }
    return dek;
  }

  /** Best-effort zeroization of the in-memory master key (tests/shutdown). */
  destroy(): void {
    zeroize(this.masterKey);
  }
}

export interface VaultTransitKmsOptions {
  addr?: string;
  token?: string;
  keyName?: string;
  keyId?: string;
  namespace?: string;
  timeoutMs?: number;
  /** Set true only when the Vault/OpenBao transit key was created with derived=true. */
  useDerivedContext?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * HashiCorp Vault / OpenBao Transit secrets engine adapter.
 * Calls POST `/v1/transit/encrypt/<key>` and `/v1/transit/decrypt/<key>`.
 */
export class VaultTransitKms implements KmsProvider {
  readonly keyId: string;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly encodedKeyName: string;
  private readonly namespace?: string;
  private readonly timeoutMs: number;
  private readonly useDerivedContext: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(options: VaultTransitKmsOptions = {}) {
    const addr = (options.addr ?? serverEnv.VAULT_ADDR)?.trim();
    const token = (options.token ?? serverEnv.VAULT_TOKEN)?.trim();
    const keyName = (options.keyName ?? serverEnv.VAULT_TRANSIT_KEY)?.trim();

    if (!addr || !token || !keyName) {
      throw new CryptoError(
        "KMS_CONFIG_ERROR",
        "VAULT_ADDR, VAULT_TOKEN, and VAULT_TRANSIT_KEY are required for VaultTransitKms",
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(addr);
    } catch {
      throw new CryptoError("KMS_CONFIG_ERROR", "VAULT_ADDR is not a valid URL");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new CryptoError("KMS_CONFIG_ERROR", "VAULT_ADDR must use http or https");
    }
    if (readNodeEnv() === "production" && parsed.protocol !== "https:") {
      throw new CryptoError("KMS_CONFIG_ERROR", "VAULT_ADDR must use https in production");
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_VAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new CryptoError("INVALID_CONFIG", "Vault timeoutMs must be a positive number");
    }

    this.baseUrl = addr.replace(/\/+$/, "");
    this.token = token;
    this.encodedKeyName = encodeURIComponent(keyName);
    this.keyId = options.keyId ?? `vault-${keyName}`;
    this.namespace = options.namespace;
    this.timeoutMs = timeoutMs;
    this.useDerivedContext = options.useDerivedContext ?? false;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async wrap(plaintextDek: Uint8Array, context?: KmsContext): Promise<string> {
    assertValidDek(plaintextDek, "DEK");
    const body: Record<string, string> = {
      plaintext: Buffer.from(
        plaintextDek.buffer,
        plaintextDek.byteOffset,
        plaintextDek.byteLength,
      ).toString("base64"),
    };
    if (this.useDerivedContext && context) {
      body.context = canonicalContextBuffer(this.keyId, context).toString("base64");
    }

    const data = await this.post(`/v1/transit/encrypt/${this.encodedKeyName}`, body);
    const ciphertext = data.ciphertext;
    if (typeof ciphertext !== "string" || !ciphertext.startsWith("vault:")) {
      throw new CryptoError("KMS_ERROR", "Vault encrypt response missing valid ciphertext");
    }
    return ciphertext;
  }

  async unwrap(wrappedDek: string, kekId: string, context?: KmsContext): Promise<Uint8Array> {
    if (!constantTimeEqual(kekId, this.keyId)) {
      throw new CryptoError("KEK_MISMATCH", "Wrapped DEK kekId does not match Vault keyId");
    }
    if (typeof wrappedDek !== "string" || !wrappedDek.startsWith("vault:")) {
      throw new CryptoError("MALFORMED_CIPHERTEXT", "Invalid Vault wrapped DEK format");
    }
    const body: Record<string, string> = { ciphertext: wrappedDek };
    if (this.useDerivedContext && context) {
      body.context = canonicalContextBuffer(this.keyId, context).toString("base64");
    }

    const data = await this.post(`/v1/transit/decrypt/${this.encodedKeyName}`, body);
    const plaintext = data.plaintext;
    if (typeof plaintext !== "string") {
      throw new CryptoError("KMS_ERROR", "Vault decrypt response missing plaintext");
    }
    const dek = decodeStrictStandardBase64(plaintext, "Vault plaintext DEK");
    if (dek.byteLength !== DEK_BYTE_LENGTH) {
      zeroize(dek);
      throw new CryptoError("KMS_ERROR", "Vault returned DEK with invalid length");
    }
    return dek;
  }

  private async post(path: string, body: Record<string, string>): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Vault-Token": this.token,
    };
    if (this.namespace) {
      headers["X-Vault-Namespace"] = this.namespace;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new CryptoError("KMS_ERROR", "Vault Transit request failed or timed out");
    }

    if (!response.ok) {
      throw new CryptoError("KMS_ERROR", `Vault Transit returned HTTP ${response.status}`);
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new CryptoError("KMS_ERROR", "Vault Transit returned invalid JSON");
    }
    if (!json || typeof json !== "object" || !("data" in json)) {
      throw new CryptoError("KMS_ERROR", "Vault Transit response missing data field");
    }
    const data = (json as { data: unknown }).data;
    if (!data || typeof data !== "object") {
      throw new CryptoError("KMS_ERROR", "Vault Transit response data is invalid");
    }
    return data as Record<string, unknown>;
  }
}

/**
 * Minimal AWS KMS API contract. `AwsKmsSdkAdapter` (./aws-kms-adapter.ts)
 * implements it over `@aws-sdk/client-kms` Encrypt/Decrypt commands;
 * `createKmsFromEnv` builds that adapter from env credentials in non-prod.
 */
export interface AwsKmsClientLike {
  encrypt(input: {
    KeyId: string;
    Plaintext: Uint8Array;
    EncryptionContext?: Record<string, string>;
  }): Promise<{ CiphertextBlob?: Uint8Array; KeyId?: string }>;
  decrypt(input: {
    KeyId?: string;
    CiphertextBlob: Uint8Array;
    EncryptionContext?: Record<string, string>;
  }): Promise<{ Plaintext?: Uint8Array; KeyId?: string }>;
}

export interface AwsKmsOptions {
  client: AwsKmsClientLike;
  keyId?: string;
  region?: string;
}

export class AwsKms implements KmsProvider {
  readonly keyId: string;
  readonly region: string | undefined;
  private readonly client: AwsKmsClientLike;

  constructor(options: AwsKmsOptions) {
    if (
      !options?.client ||
      typeof options.client.encrypt !== "function" ||
      typeof options.client.decrypt !== "function"
    ) {
      throw new CryptoError("KMS_CONFIG_ERROR", "AwsKms requires an injected KMS client");
    }
    const keyId = (options.keyId ?? serverEnv.AWS_KMS_KEY_ID)?.trim();
    if (!keyId) {
      throw new CryptoError("KMS_CONFIG_ERROR", "AWS_KMS_KEY_ID is required for AwsKms");
    }
    this.client = options.client;
    this.keyId = keyId;
    this.region = (options.region ?? serverEnv.AWS_KMS_REGION)?.trim() || undefined;
  }

  async wrap(plaintextDek: Uint8Array, context?: KmsContext): Promise<string> {
    assertValidDek(plaintextDek, "DEK");
    const encCtx = serializeKmsContext(context);
    let result: { CiphertextBlob?: Uint8Array };
    try {
      result = await this.client.encrypt({
        KeyId: this.keyId,
        Plaintext: plaintextDek,
        ...(Object.keys(encCtx).length > 0 ? { EncryptionContext: encCtx } : {}),
      });
    } catch {
      throw new CryptoError("KMS_ERROR", "AWS KMS encrypt call failed");
    }
    if (!result.CiphertextBlob || result.CiphertextBlob.byteLength === 0) {
      throw new CryptoError("KMS_ERROR", "AWS KMS encrypt response missing CiphertextBlob");
    }
    return `${AWS_WRAP_PREFIX}.${encodeBase64Url(result.CiphertextBlob)}`;
  }

  async unwrap(wrappedDek: string, kekId: string, context?: KmsContext): Promise<Uint8Array> {
    if (!constantTimeEqual(kekId, this.keyId)) {
      throw new CryptoError("KEK_MISMATCH", "Wrapped DEK kekId does not match AWS KMS keyId");
    }
    if (typeof wrappedDek !== "string") {
      throw new CryptoError("MALFORMED_CIPHERTEXT", "Wrapped DEK must be a string");
    }
    const prefix = `${AWS_WRAP_PREFIX}.`;
    if (!wrappedDek.startsWith(prefix)) {
      throw new CryptoError("MALFORMED_CIPHERTEXT", "Invalid AWS KMS wrapped DEK format");
    }
    const blob = decodeBase64UrlStrict(wrappedDek.slice(prefix.length), "awsCiphertextBlob");
    if (blob.byteLength === 0) {
      throw new CryptoError("MALFORMED_CIPHERTEXT", "Empty AWS KMS ciphertext blob");
    }
    const encCtx = serializeKmsContext(context);
    let result: { Plaintext?: Uint8Array };
    try {
      result = await this.client.decrypt({
        KeyId: this.keyId,
        CiphertextBlob: blob,
        ...(Object.keys(encCtx).length > 0 ? { EncryptionContext: encCtx } : {}),
      });
    } catch {
      throw new CryptoError("KMS_ERROR", "AWS KMS decrypt call failed");
    }
    if (!result.Plaintext || result.Plaintext.byteLength !== DEK_BYTE_LENGTH) {
      if (result.Plaintext) zeroize(result.Plaintext);
      throw new CryptoError("KMS_ERROR", "AWS KMS decrypt returned invalid DEK length");
    }
    return Buffer.from(result.Plaintext);
  }
}

export interface CreateKmsOptions {
  provider?: "local" | "vault" | "aws";
  local?: LocalKmsOptions;
  vault?: VaultTransitKmsOptions;
  awsClient?: AwsKmsClientLike;
  /** Test seam: SDK sender the real adapter wraps instead of a `KMSClient`. */
  awsSdkSender?: AwsKmsCommandSender;
  awsKeyId?: string;
  awsRegion?: string;
}

/** Construct a KMS provider from validated `serverEnv` configuration. */
export function createKmsFromEnv(options: CreateKmsOptions = {}): KmsProvider {
  const provider = options.provider ?? serverEnv.KMS_PROVIDER;
  if (!provider) {
    if (readNodeEnv() === "production") {
      throw new CryptoError(
        "KMS_CONFIG_ERROR",
        "KMS_PROVIDER must be set to 'vault' or 'aws' in production",
      );
    }
    return new LocalKms(options.local);
  }
  switch (provider) {
    case "local":
      return new LocalKms(options.local);
    case "vault":
      return new VaultTransitKms(options.vault);
    case "aws": {
      // HA-015: production boot (`assertProductionReady` in env.ts) refuses
      // KMS_PROVIDER=aws until real ap-south-1 KMS credentials are provisioned
      // and verified, so the default SDK client is only constructed outside
      // production. An explicitly injected client/sender (tests, deliberate
      // wiring) stays available. Lift both gates together under HA-015.
      if (!options.awsClient && !options.awsSdkSender && readNodeEnv() === "production") {
        throw new CryptoError(
          "KMS_CONFIG_ERROR",
          "Default AWS KMS SDK client is refused in production until HA-015 credentials are verified (use vault)",
        );
      }
      const client =
        options.awsClient ??
        createAwsKmsClientLikeFromEnv({ region: options.awsRegion, sender: options.awsSdkSender });
      return new AwsKms({
        client,
        keyId: options.awsKeyId,
        region: options.awsRegion,
      });
    }
  }
}
