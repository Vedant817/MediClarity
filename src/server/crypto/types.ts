// T2.3 — Shared constants, types, and coded errors for envelope encryption.
//
// Errors deliberately carry only a machine-readable code and a safe static
// message: key material, plaintext, tokens, and raw ciphertext are never
// interpolated into error messages or logged.

export const CIPHERTEXT_VERSION = "v1" as const;
export const DEK_ALGORITHM = "aes-256-gcm" as const;
export const DEK_BYTE_LENGTH = 32;
export const NONCE_BYTE_LENGTH = 12;
export const AUTH_TAG_BYTE_LENGTH = 16;
export const MAX_DEK_CACHE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_DEK_CACHE_MAX_ENTRIES = 1024;
export const DEFAULT_VAULT_TIMEOUT_MS = 5_000;

export type CryptoErrorCode =
  | "INVALID_INPUT"
  | "INVALID_CONFIG"
  | "INVALID_AAD"
  | "INVALID_KEY"
  | "INVALID_MASTER_KEY"
  | "MALFORMED_CIPHERTEXT"
  | "DECRYPT_FAILED"
  | "KEY_NOT_FOUND"
  | "KEK_MISMATCH"
  | "TENANT_MISMATCH"
  | "VERSION_CONFLICT"
  | "PRODUCTION_REFUSED"
  | "KMS_CONFIG_ERROR"
  | "KMS_ERROR";

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = "CryptoError";
    this.code = code;
  }
}

export interface AadContext {
  orgId: string;
  collection: string;
  field: string;
  docId: string;
  schemaVersion: number;
}

export interface ParsedCiphertext {
  version: typeof CIPHERTEXT_VERSION;
  kekId: string;
  dekVersion: number;
  nonce: Buffer;
  ciphertext: Buffer;
  tag: Buffer;
}

export interface KmsContext {
  orgId?: string;
  dekVersion?: number;
  purpose?: string;
}

export interface KmsProvider {
  readonly keyId: string;
  wrap(plaintextDek: Uint8Array, context?: KmsContext): Promise<string>;
  unwrap(wrappedDek: string, kekId: string, context?: KmsContext): Promise<Uint8Array>;
}

export interface KeyRingEntry {
  tenantId: string;
  dekVersion: number;
  kekId: string;
  wrappedDek: string;
  algorithm: typeof DEK_ALGORITHM;
  status: "active" | "retired";
  createdAt: Date;
  rotatedAt?: Date | null;
}

export interface KeyRingStore {
  getActive(tenantId: string): Promise<KeyRingEntry | null>;
  getVersion(tenantId: string, dekVersion: number): Promise<KeyRingEntry | null>;
  insertActiveVersion(entry: Omit<KeyRingEntry, "status" | "rotatedAt">): Promise<KeyRingEntry>;
  deleteTenant(tenantId: string): Promise<number>;
  listTenant(tenantId: string): Promise<KeyRingEntry[]>;
}

export function assertNonEmptyIdentifier(value: string, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new CryptoError("INVALID_INPUT", `${label} must be a non-empty string`);
  }
  if (value.includes("\0") || value.trim().length === 0) {
    throw new CryptoError("INVALID_INPUT", `${label} contains invalid characters`);
  }
  return value;
}

export function assertPositiveSafeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CryptoError("INVALID_INPUT", `${label} must be a positive safe integer`);
  }
  return value;
}

/** Best-effort zeroization of mutable key buffers after use. */
export function zeroize(buffer: Uint8Array | null | undefined): void {
  if (!buffer) return;
  buffer.fill(0);
}
