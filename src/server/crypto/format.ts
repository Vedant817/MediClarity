// T2.3 — Versioned ciphertext encoding and strict decoding.
//
// Format: `v1.<kekId>.<dekVersion>.<nonce>.<ct>.<tag>`
// - Segment 0: literal version `"v1"`.
// - Segment 1: canonical unpadded base64url of UTF-8 `kekId` (so key IDs such
//   as AWS ARNs or Vault paths containing `:`, `/`, or `.` round-trip safely).
// - Segment 2: positive decimal integer `dekVersion` (no leading zeros).
// - Segment 3: canonical unpadded base64url of the 12-byte GCM nonce.
// - Segment 4: canonical unpadded base64url of ciphertext (empty allowed).
// - Segment 5: canonical unpadded base64url of the 16-byte GCM auth tag.

import {
  AUTH_TAG_BYTE_LENGTH,
  CIPHERTEXT_VERSION,
  CryptoError,
  NONCE_BYTE_LENGTH,
} from "./types.ts";
import type { ParsedCiphertext } from "./types.ts";

const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;
const POSITIVE_INT_RE = /^[1-9][0-9]*$/;
const SEGMENT_COUNT = 6;

export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64url");
}

/**
 * Decode unpadded base64url strictly: rejects invalid characters, padding,
 * whitespace, and non-zero unused trailing bits by checking round-trip parity.
 */
export function decodeBase64UrlStrict(segment: string, label: string): Buffer {
  if (typeof segment !== "string" || !BASE64URL_RE.test(segment) || segment.length % 4 === 1) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", `Invalid base64url encoding for ${label}`);
  }
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", `Non-canonical base64url encoding for ${label}`);
  }
  return bytes;
}

export function formatCiphertext(parts: {
  kekId: string;
  dekVersion: number;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
}): string {
  if (typeof parts.kekId !== "string" || parts.kekId.length === 0) {
    throw new CryptoError("INVALID_INPUT", "kekId must be a non-empty string");
  }
  if (!Number.isSafeInteger(parts.dekVersion) || parts.dekVersion < 1) {
    throw new CryptoError("INVALID_INPUT", "dekVersion must be a positive safe integer");
  }
  if (parts.nonce.byteLength !== NONCE_BYTE_LENGTH) {
    throw new CryptoError("INVALID_INPUT", `nonce must be ${NONCE_BYTE_LENGTH} bytes`);
  }
  if (parts.tag.byteLength !== AUTH_TAG_BYTE_LENGTH) {
    throw new CryptoError("INVALID_INPUT", `auth tag must be ${AUTH_TAG_BYTE_LENGTH} bytes`);
  }
  const encodedKekId = encodeBase64Url(Buffer.from(parts.kekId, "utf8"));
  return [
    CIPHERTEXT_VERSION,
    encodedKekId,
    String(parts.dekVersion),
    encodeBase64Url(parts.nonce),
    encodeBase64Url(parts.ciphertext),
    encodeBase64Url(parts.tag),
  ].join(".");
}

export function parseCiphertext(encoded: string): ParsedCiphertext {
  if (typeof encoded !== "string" || encoded.length === 0) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", "Ciphertext must be a non-empty string");
  }
  const segments = encoded.split(".");
  if (segments.length !== SEGMENT_COUNT) {
    throw new CryptoError(
      "MALFORMED_CIPHERTEXT",
      `Ciphertext must have exactly ${SEGMENT_COUNT} segments`,
    );
  }
  const [version, kekIdSeg, dekVersionSeg, nonceSeg, ctSeg, tagSeg] = segments;
  if (version !== CIPHERTEXT_VERSION) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", "Unsupported ciphertext version");
  }
  if (kekIdSeg.length === 0) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", "Missing kekId segment");
  }
  const kekIdBytes = decodeBase64UrlStrict(kekIdSeg, "kekId");
  const kekId = kekIdBytes.toString("utf8");
  if (kekId.length === 0 || kekId.includes("\0")) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", "Invalid kekId value");
  }
  if (!POSITIVE_INT_RE.test(dekVersionSeg)) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", "Invalid dekVersion segment");
  }
  const dekVersion = Number(dekVersionSeg);
  if (!Number.isSafeInteger(dekVersion) || dekVersion < 1) {
    throw new CryptoError("MALFORMED_CIPHERTEXT", "dekVersion is out of safe integer range");
  }
  const nonce = decodeBase64UrlStrict(nonceSeg, "nonce");
  if (nonce.byteLength !== NONCE_BYTE_LENGTH) {
    throw new CryptoError(
      "MALFORMED_CIPHERTEXT",
      `Invalid nonce length: expected ${NONCE_BYTE_LENGTH} bytes`,
    );
  }
  const ciphertext = decodeBase64UrlStrict(ctSeg, "ciphertext");
  const tag = decodeBase64UrlStrict(tagSeg, "tag");
  if (tag.byteLength !== AUTH_TAG_BYTE_LENGTH) {
    throw new CryptoError(
      "MALFORMED_CIPHERTEXT",
      `Invalid auth tag length: expected ${AUTH_TAG_BYTE_LENGTH} bytes`,
    );
  }

  return {
    version: CIPHERTEXT_VERSION,
    kekId,
    dekVersion,
    nonce,
    ciphertext,
    tag,
  };
}
