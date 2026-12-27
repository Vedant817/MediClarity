// T2.3 — Domain-separated HMAC-SHA256 blind index & constant-time compare.
//
// Blind indexes support exact-match lookup on encrypted columns without
// exposing plaintext values in indexes. Use a dedicated per-tenant key (not
// the raw AES-GCM DEK); `deriveBlindIndexKey` provides HKDF-SHA256 derivation.

import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import { CryptoError, DEK_BYTE_LENGTH, assertNonEmptyIdentifier } from "./types.ts";

export const DEFAULT_BLIND_INDEX_DOMAIN = "mediclarity.blind-index.v1";
const BLIND_INDEX_KEY_INFO = "mediclarity.blind-index.key.v1";

/** Normalize blind-index inputs consistently before HMACing. */
export function normalizeBlindIndexInput(value: string): string {
  if (typeof value !== "string") {
    throw new CryptoError("INVALID_INPUT", "Blind index input must be a string");
  }
  return value.normalize("NFC").trim().toLowerCase();
}

/**
 * Derive a dedicated 32-byte blind-index key from a tenant root/DEK secret
 * using HKDF-SHA256 so the encryption key is never reused directly for HMAC.
 */
export function deriveBlindIndexKey(
  tenantSecret: Uint8Array,
  purpose = BLIND_INDEX_KEY_INFO,
): Buffer {
  if (tenantSecret.byteLength < DEK_BYTE_LENGTH) {
    throw new CryptoError("INVALID_KEY", `Tenant secret must be at least ${DEK_BYTE_LENGTH} bytes`);
  }
  const info = assertNonEmptyIdentifier(purpose, "HKDF purpose");
  const derived = hkdfSync("sha256", tenantSecret, Buffer.alloc(0), info, DEK_BYTE_LENGTH);
  return Buffer.from(derived);
}

/** Compute a domain-separated HMAC-SHA256 blind index over normalized input. */
export function blindIndex(
  tenantKey: Uint8Array,
  value: string,
  domain = DEFAULT_BLIND_INDEX_DOMAIN,
): string {
  if (tenantKey.byteLength < DEK_BYTE_LENGTH) {
    throw new CryptoError(
      "INVALID_KEY",
      `Blind index key must be at least ${DEK_BYTE_LENGTH} bytes`,
    );
  }
  const safeDomain = assertNonEmptyIdentifier(domain, "Blind index domain");
  const normalized = normalizeBlindIndexInput(value);
  return createHmac("sha256", tenantKey)
    .update(safeDomain, "utf8")
    .update("\0", "utf8")
    .update(normalized, "utf8")
    .digest("hex");
}

/**
 * Constant-time equality comparison using `node:crypto.timingSafeEqual`.
 * Equal-length inputs are compared directly; unequal-length inputs compare
 * fixed-size SHA-256 digests so comparison never throws or short-circuits on
 * content mismatch.
 */
export function constantTimeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const bufA =
    typeof a === "string"
      ? Buffer.from(a, "utf8")
      : Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const bufB =
    typeof b === "string"
      ? Buffer.from(b, "utf8")
      : Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (bufA.byteLength !== bufB.byteLength) {
    const hashA = createHash("sha256").update(bufA).digest();
    const hashB = createHash("sha256").update(bufB).digest();
    timingSafeEqual(hashA, hashB);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}
