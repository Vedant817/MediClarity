// P8 T8.6 — ABDM Fidelius-style ECDH + HKDF-SHA256 + AES-256-GCM helpers.
//
// IMPORTANT COMPLIANCE / PROTOCOL NOTE:
// ABDM's official Fidelius specification defines Curve25519 / ECDH key
// exchange with 32-byte nonces XORed into an HKDF salt and AES-GCM payload
// encryption. Exact wire encodings (e.g., X.509 SPKI vs raw 32-byte base64
// public keys, HKDF info string, and IV/tag concatenation order inside
// `entries[].content`) MUST be verified against the official ABDM Sandbox
// Fidelius spec and test vectors before any live sandbox or production use.

import crypto from "node:crypto";

export const ABDM_CRYPTO_ALGORITHM = "ECDH-X25519-HKDF-SHA256-AES-256-GCM" as const;
const DEFAULT_HKDF_INFO = "ABDM-FIDELIUS-V1";
const NONCE_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const AES_KEY_BYTES = 32;

export class AbdmCryptoError extends Error {
  readonly code: "INVALID_KEY" | "INVALID_NONCE" | "INVALID_CIPHERTEXT" | "DECRYPTION_FAILED";

  constructor(
    code: "INVALID_KEY" | "INVALID_NONCE" | "INVALID_CIPHERTEXT" | "DECRYPTION_FAILED",
    message: string,
  ) {
    super(message);
    this.name = "AbdmCryptoError";
    this.code = code;
  }
}

export type AbdmEcdhKeyPair = {
  /** Base64-encoded PKCS#8 DER private key (kept in memory only; never log). */
  privateKey: string;
  /** Base64-encoded SPKI DER public key. */
  publicKey: string;
  /** Base64-encoded raw 32-byte X25519 public key. */
  rawPublicKey: string;
  /** Base64-encoded 32-byte random nonce for HKDF salt derivation. */
  nonce: string;
};

export type AbdmEncryptedPayload = {
  algorithm: typeof ABDM_CRYPTO_ALGORITHM;
  ciphertextB64: string;
  ivB64: string;
  authTagB64: string;
  senderPublicKey: string;
  senderNonce: string;
};

export function generateEcdhKeyPair(): AbdmEcdhKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  const pkcs8Der = privateKey.export({ format: "der", type: "pkcs8" });
  const jwk = publicKey.export({ format: "jwk" });
  if (!jwk.x) {
    throw new AbdmCryptoError("INVALID_KEY", "Failed to export X25519 public JWK");
  }
  const rawPub = Buffer.from(jwk.x, "base64url");
  return {
    privateKey: Buffer.from(pkcs8Der).toString("base64"),
    publicKey: Buffer.from(spkiDer).toString("base64"),
    rawPublicKey: rawPub.toString("base64"),
    nonce: crypto.randomBytes(NONCE_BYTES).toString("base64"),
  };
}

function parseNonce(nonceB64: string): Buffer {
  if (!nonceB64 || typeof nonceB64 !== "string") {
    throw new AbdmCryptoError("INVALID_NONCE", "Nonce must be a non-empty base64 string");
  }
  const buf = Buffer.from(nonceB64, "base64");
  if (buf.length !== NONCE_BYTES) {
    throw new AbdmCryptoError("INVALID_NONCE", `Nonce must decode to ${NONCE_BYTES} bytes`);
  }
  return buf;
}

function xorBuffers(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) {
    out[i] = a[i] ^ b[i];
  }
  return out;
}

function importPublicKey(keyB64: string): crypto.KeyObject {
  if (!keyB64 || typeof keyB64 !== "string") {
    throw new AbdmCryptoError("INVALID_KEY", "Public key must be a non-empty base64 string");
  }
  const raw = Buffer.from(keyB64, "base64");
  try {
    if (raw.length === 32) {
      return crypto.createPublicKey({
        key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") },
        format: "jwk",
      });
    }
    const keyObj = crypto.createPublicKey({ key: raw, format: "der", type: "spki" });
    if (keyObj.asymmetricKeyType !== "x25519") {
      throw new AbdmCryptoError("INVALID_KEY", "Public key must be X25519");
    }
    return keyObj;
  } catch (err) {
    if (err instanceof AbdmCryptoError) throw err;
    throw new AbdmCryptoError("INVALID_KEY", "Invalid X25519 public key encoding");
  }
}

function importPrivateKey(keyB64: string): crypto.KeyObject {
  if (!keyB64 || typeof keyB64 !== "string") {
    throw new AbdmCryptoError("INVALID_KEY", "Private key must be a non-empty base64 string");
  }
  try {
    const raw = Buffer.from(keyB64, "base64");
    const keyObj = crypto.createPrivateKey({ key: raw, format: "der", type: "pkcs8" });
    if (keyObj.asymmetricKeyType !== "x25519") {
      throw new AbdmCryptoError("INVALID_KEY", "Private key must be X25519");
    }
    return keyObj;
  } catch (err) {
    if (err instanceof AbdmCryptoError) throw err;
    throw new AbdmCryptoError("INVALID_KEY", "Invalid X25519 private key encoding");
  }
}

/**
 * Derive a 256-bit AES key from X25519 ECDH shared secret and XORed 32-byte
 * nonces using HKDF-SHA256.
 */
export function deriveAbdmSessionKey(params: {
  ownPrivateKey: string;
  peerPublicKey: string;
  senderNonce: string;
  receiverNonce: string;
  info?: string;
}): Buffer {
  const privKey = importPrivateKey(params.ownPrivateKey);
  const pubKey = importPublicKey(params.peerPublicKey);
  const salt = xorBuffers(parseNonce(params.senderNonce), parseNonce(params.receiverNonce));
  const sharedSecret = crypto.diffieHellman({ privateKey: privKey, publicKey: pubKey });
  try {
    const derived = crypto.hkdfSync(
      "sha256",
      sharedSecret,
      salt,
      Buffer.from(params.info ?? DEFAULT_HKDF_INFO, "utf8"),
      AES_KEY_BYTES,
    );
    return Buffer.from(derived);
  } finally {
    sharedSecret.fill(0);
    salt.fill(0);
  }
}

export function encryptHealthInfoPayload(params: {
  plaintext: string | Buffer;
  senderKeyPair: AbdmEcdhKeyPair;
  receiverPublicKey: string;
  receiverNonce: string;
  aad?: string;
  info?: string;
}): AbdmEncryptedPayload {
  const aesKey = deriveAbdmSessionKey({
    ownPrivateKey: params.senderKeyPair.privateKey,
    peerPublicKey: params.receiverPublicKey,
    senderNonce: params.senderKeyPair.nonce,
    receiverNonce: params.receiverNonce,
    info: params.info,
  });
  const iv = crypto.randomBytes(IV_BYTES);
  try {
    const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv);
    if (params.aad) {
      cipher.setAAD(Buffer.from(params.aad, "utf8"));
    }
    const plaintextBuf =
      typeof params.plaintext === "string"
        ? Buffer.from(params.plaintext, "utf8")
        : params.plaintext;
    const encrypted = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
      algorithm: ABDM_CRYPTO_ALGORITHM,
      ciphertextB64: encrypted.toString("base64"),
      ivB64: iv.toString("base64"),
      authTagB64: authTag.toString("base64"),
      senderPublicKey: params.senderKeyPair.publicKey,
      senderNonce: params.senderKeyPair.nonce,
    };
  } finally {
    aesKey.fill(0);
  }
}

export function decryptHealthInfoPayload(params: {
  ciphertextB64: string;
  ivB64: string;
  authTagB64: string;
  receiverPrivateKey: string;
  receiverNonce: string;
  senderPublicKey: string;
  senderNonce: string;
  aad?: string;
  info?: string;
}): string {
  const iv = Buffer.from(params.ivB64, "base64");
  const authTag = Buffer.from(params.authTagB64, "base64");
  const ciphertext = Buffer.from(params.ciphertextB64, "base64");

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
    throw new AbdmCryptoError(
      "INVALID_CIPHERTEXT",
      "Encrypted payload has malformed IV, authTag, or ciphertext",
    );
  }

  const aesKey = deriveAbdmSessionKey({
    ownPrivateKey: params.receiverPrivateKey,
    peerPublicKey: params.senderPublicKey,
    senderNonce: params.senderNonce,
    receiverNonce: params.receiverNonce,
    info: params.info,
  });

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey, iv);
    if (params.aad) {
      decipher.setAAD(Buffer.from(params.aad, "utf8"));
    }
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    throw new AbdmCryptoError(
      "DECRYPTION_FAILED",
      "Failed to decrypt or authenticate ABDM health info payload",
    );
  } finally {
    aesKey.fill(0);
  }
}
