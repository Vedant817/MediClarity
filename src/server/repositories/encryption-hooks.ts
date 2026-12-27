// T2.4: explicit envelope-encryption helpers for PHI fields in repositories.
// Keeps encrypted fields strictly optional/non-breaking during expand->migrate->contract:
// - Values already matching `v1.` ciphertext format are decrypted transparently on read.
// - Plaintext legacy rows remain readable until scripts/migrations/20261226-encrypt-phi.ts runs.
// - Writes encrypt whenever KMS is configured (KMS_PROVIDER set).
import { serverEnv } from "../../lib/env.ts";
import {
  createKmsFromEnv,
  EnvelopeCrypto,
  MongoKeyRingStore,
  parseCiphertext,
  type AadContext,
  type KmsProvider,
} from "../crypto/index.ts";
import KeyRing from "../../models/keyRing.ts";

export function isCiphertext(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("v1.")) return false;
  try {
    parseCiphertext(value);
    return true;
  } catch {
    return false;
  }
}

export interface PhiFieldSpec {
  readonly collection: string;
  readonly fields: readonly string[];
}

/**
 * Canonical PHI field map for application-level envelope encryption (T2.4).
 * Numeric trend values (`LabResult.value`, `unit`, `flag`, `canonicalName`, `date`)
 * stay plaintext by ADR-0034 so trend/dashboard queries stay indexed and fast;
 * raw OCR, summaries, free-text notes, and printed originals are encrypted.
 */
export const ENCRYPTED_PHI_FIELDS: readonly PhiFieldSpec[] = Object.freeze([
  { collection: "reports", fields: ["ocr", "summary", "fileUrl"] },
  { collection: "conversations", fields: ["context.summary", "context.ocr"] },
  { collection: "labresults", fields: ["original.test", "refText", "sourceSpan.quote"] },
  { collection: "medications", fields: ["name"] },
  { collection: "appointments", fields: ["reason"] },
  { collection: "feedbackreports", fields: ["message"] },
  { collection: "profiles", fields: ["displayName", "dob"] },
]);

let cachedCrypto: { provider: string; crypto: EnvelopeCrypto } | null = null;

export function isFieldEncryptionEnabled(): boolean {
  return Boolean(serverEnv.KMS_PROVIDER);
}

export function getEnvelopeCrypto(overrideKms?: KmsProvider): EnvelopeCrypto {
  const keyRing = new MongoKeyRingStore(KeyRing as never);
  if (overrideKms) {
    return new EnvelopeCrypto({ kms: overrideKms, keyRing });
  }
  const provider = serverEnv.KMS_PROVIDER;
  if (!provider) {
    throw new Error("KMS_PROVIDER is not configured; field encryption unavailable");
  }
  if (cachedCrypto && cachedCrypto.provider === provider) {
    return cachedCrypto.crypto;
  }
  const kms = createKmsFromEnv();
  const crypto = new EnvelopeCrypto({ kms, keyRing });
  cachedCrypto = { provider, crypto };
  return crypto;
}

export function resetEnvelopeCryptoCache(): void {
  cachedCrypto?.crypto.clearCache();
  cachedCrypto = null;
}

export function phiAad(
  orgOrUserId: string,
  collection: string,
  field: string,
  docId: string,
): AadContext {
  return {
    orgId: orgOrUserId,
    collection,
    field,
    docId,
    schemaVersion: 1,
  };
}

export async function encryptPhiString(
  crypto: EnvelopeCrypto,
  orgOrUserId: string,
  collection: string,
  field: string,
  docId: string,
  value: unknown,
): Promise<unknown> {
  if (typeof value !== "string" || value.length === 0) return value;
  if (isCiphertext(value)) return value;
  return crypto.encrypt(orgOrUserId, value, phiAad(orgOrUserId, collection, field, docId));
}

export async function decryptPhiString(
  crypto: EnvelopeCrypto,
  orgOrUserId: string,
  collection: string,
  field: string,
  docId: string,
  value: unknown,
): Promise<unknown> {
  if (typeof value !== "string" || !isCiphertext(value)) return value;
  const plain = await crypto.decrypt(
    orgOrUserId,
    value,
    phiAad(orgOrUserId, collection, field, docId),
  );
  return plain.toString("utf8");
}

const FORBIDDEN_PATH_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafePathKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_PATH_KEYS.has(key);
}

function getNested(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (!isSafePathKey(part)) return undefined;
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function setNested(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (key.length === 0 || key === "__proto__" || key === "constructor" || key === "prototype") {
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(cur, key)) return;
    const next = cur[key];
    if (!next || typeof next !== "object" || Array.isArray(next)) return;
    cur = next as Record<string, unknown>;
  }
  const leaf = parts[parts.length - 1];
  if (leaf.length === 0 || leaf === "__proto__" || leaf === "constructor" || leaf === "prototype") {
    return;
  }
  Object.defineProperty(cur, leaf, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

export async function encryptPhiDocument(
  crypto: EnvelopeCrypto,
  orgOrUserId: string,
  collection: string,
  docId: string,
  doc: Record<string, unknown>,
  fields: readonly string[],
): Promise<Record<string, unknown>> {
  const copy = structuredClone(doc);
  for (const field of fields) {
    const current = getNested(copy, field);
    if (typeof current === "string" && current.length > 0 && !isCiphertext(current)) {
      setNested(
        copy,
        field,
        await encryptPhiString(crypto, orgOrUserId, collection, field, docId, current),
      );
    }
  }
  return copy;
}

export async function decryptPhiDocument(
  crypto: EnvelopeCrypto,
  orgOrUserId: string,
  collection: string,
  docId: string,
  doc: Record<string, unknown>,
  fields: readonly string[],
): Promise<Record<string, unknown>> {
  const copy = structuredClone(doc);
  for (const field of fields) {
    const current = getNested(copy, field);
    if (typeof current === "string" && isCiphertext(current)) {
      setNested(
        copy,
        field,
        await decryptPhiString(crypto, orgOrUserId, collection, field, docId, current),
      );
    }
  }
  return copy;
}
