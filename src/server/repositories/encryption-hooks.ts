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
import type { TenantContext } from "./context.ts";
import type { FieldTransform } from "./scoped.ts";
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
  { collection: "reports", fields: ["ocr", "summary", "summaryExcerpt", "fileUrl"] },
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

function resolveDocId(doc: Record<string, unknown>): string | null {
  const id = doc._id ?? doc.id;
  if (id === undefined || id === null) return null;
  if (typeof id === "string" && id.length > 0) return id;
  if (
    typeof id === "object" &&
    typeof (id as { toString?: () => string }).toString === "function"
  ) {
    const text = (id as { toString: () => string }).toString();
    return text && text !== "[object Object]" ? text : null;
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Encrypt PHI fields inside an update document (`$set` / `$setOnInsert`) for
 * a known `docId`. Leaves non-PHI fields untouched.
 */
export async function encryptPhiUpdate(
  crypto: EnvelopeCrypto,
  orgOrUserId: string,
  collection: string,
  docId: string,
  update: Record<string, unknown>,
  fields: readonly string[],
): Promise<Record<string, unknown>> {
  const copy: Record<string, unknown> = { ...update };
  for (const op of ["$set", "$setOnInsert"] as const) {
    const sub = copy[op];
    if (!isPlainRecord(sub)) continue;
    const encryptedSub: Record<string, unknown> = { ...sub };
    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(encryptedSub, field)) {
        const val = encryptedSub[field];
        if (typeof val === "string" && val.length > 0 && !isCiphertext(val)) {
          encryptedSub[field] = await encryptPhiString(
            crypto,
            orgOrUserId,
            collection,
            field,
            docId,
            val,
          );
        }
      } else {
        const nested = getNested(encryptedSub, field);
        if (typeof nested === "string" && nested.length > 0 && !isCiphertext(nested)) {
          setNested(
            encryptedSub,
            field,
            await encryptPhiString(crypto, orgOrUserId, collection, field, docId, nested),
          );
        }
      }
    }
    copy[op] = encryptedSub;
  }
  return copy;
}

/**
 * Build a live `FieldTransform` for a collection in `ENCRYPTED_PHI_FIELDS`.
 * Supports both `.lean()` plain objects and hydrated Mongoose documents.
 * Encrypts on write (binding AAD to `orgId`/`userId` + `collection` + `field`
 * + `docId`) and transparently decrypts `v1.*` ciphertexts on read while
 * keeping legacy plaintext rows readable.
 */
export function createCollectionFieldTransform(
  collection: string,
  cryptoProvider: () => EnvelopeCrypto,
  options: { generateId?: () => unknown } = {},
): FieldTransform | undefined {
  const spec = ENCRYPTED_PHI_FIELDS.find((entry) => entry.collection === collection);
  if (!spec) return undefined;
  const fields = spec.fields;

  return {
    generateId: options.generateId,
    async beforeWrite(ctx: TenantContext, doc: Record<string, unknown>) {
      const ownerScope = ctx.orgId ?? ctx.userId;
      const docId = resolveDocId(doc);
      if (!docId) {
        throw new Error(
          `Cannot envelope-encrypt "${collection}" document without an _id for AAD binding`,
        );
      }
      const crypto = cryptoProvider();
      const plainClone: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(doc)) {
        if (k === "_id") continue;
        plainClone[k] = v;
      }
      const encrypted = await encryptPhiDocument(
        crypto,
        ownerScope,
        collection,
        docId,
        plainClone,
        fields,
      );
      return { ...encrypted, _id: doc._id };
    },
    async afterRead(ctx: TenantContext, doc: Record<string, unknown>) {
      const ownerScope = ctx.orgId ?? ctx.userId;
      const docId = resolveDocId(doc);
      if (!docId) return doc;
      const crypto = cryptoProvider();
      // Hydrated Mongoose Document: mutate known encrypted fields via `.set()`
      // so getters, methods, and `.toObject()` remain intact.
      const maybeDoc = doc as {
        get?: (path: string) => unknown;
        set?: (path: string, value: unknown) => unknown;
        isNew?: boolean;
      };
      if (typeof maybeDoc.get === "function" && typeof maybeDoc.set === "function") {
        for (const field of fields) {
          const current = maybeDoc.get(field);
          if (typeof current === "string" && isCiphertext(current)) {
            const plain = await decryptPhiString(
              crypto,
              ownerScope,
              collection,
              field,
              docId,
              current,
            );
            maybeDoc.set(field, plain);
          }
        }
        return doc;
      }
      // Plain `.lean()` object: only decrypt if at least one field holds `v1.` ciphertext.
      let hasCiphertext = false;
      for (const field of fields) {
        if (isCiphertext(getNested(doc, field))) {
          hasCiphertext = true;
          break;
        }
      }
      if (!hasCiphertext) return doc;
      const plainDoc = await decryptPhiDocument(crypto, ownerScope, collection, docId, doc, fields);
      return { ...plainDoc, _id: doc._id };
    },
  };
}
