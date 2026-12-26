// T2.3 — AES-256-GCM authenticated encryption primitives via Node `crypto`.
//
// Callers of the high-level EnvelopeCrypto service never supply a nonce; a
// fresh 96-bit CSPRNG nonce is generated per encryption. The optional `nonce`
// parameter here exists solely to verify known-answer test vectors.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import {
  AUTH_TAG_BYTE_LENGTH,
  CryptoError,
  DEK_ALGORITHM,
  DEK_BYTE_LENGTH,
  NONCE_BYTE_LENGTH,
} from "./types.ts";

export interface EncryptResult {
  nonce: Buffer;
  ciphertext: Buffer;
  tag: Buffer;
}

export function encryptAes256Gcm(input: {
  key: Uint8Array;
  plaintext: Uint8Array;
  aad: Uint8Array;
  nonce?: Uint8Array;
}): EncryptResult {
  if (input.key.byteLength !== DEK_BYTE_LENGTH) {
    throw new CryptoError("INVALID_KEY", `AES-256-GCM key must be ${DEK_BYTE_LENGTH} bytes`);
  }
  const nonce = input.nonce ? Buffer.from(input.nonce) : randomBytes(NONCE_BYTE_LENGTH);
  if (nonce.byteLength !== NONCE_BYTE_LENGTH) {
    throw new CryptoError("INVALID_INPUT", `AES-256-GCM nonce must be ${NONCE_BYTE_LENGTH} bytes`);
  }

  const cipher = createCipheriv(DEK_ALGORITHM, input.key, nonce, {
    authTagLength: AUTH_TAG_BYTE_LENGTH,
  });
  cipher.setAAD(input.aad);
  const ciphertext = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  if (tag.byteLength !== AUTH_TAG_BYTE_LENGTH) {
    throw new CryptoError("DECRYPT_FAILED", "Unexpected authentication tag length");
  }
  return { nonce, ciphertext, tag };
}

export function decryptAes256Gcm(input: {
  key: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
  aad: Uint8Array;
}): Buffer {
  if (input.key.byteLength !== DEK_BYTE_LENGTH) {
    throw new CryptoError("INVALID_KEY", `AES-256-GCM key must be ${DEK_BYTE_LENGTH} bytes`);
  }
  if (input.nonce.byteLength !== NONCE_BYTE_LENGTH) {
    throw new CryptoError(
      "MALFORMED_CIPHERTEXT",
      `AES-256-GCM nonce must be ${NONCE_BYTE_LENGTH} bytes`,
    );
  }
  if (input.tag.byteLength !== AUTH_TAG_BYTE_LENGTH) {
    throw new CryptoError(
      "MALFORMED_CIPHERTEXT",
      `AES-256-GCM auth tag must be ${AUTH_TAG_BYTE_LENGTH} bytes`,
    );
  }

  try {
    const decipher = createDecipheriv(DEK_ALGORITHM, input.key, input.nonce, {
      authTagLength: AUTH_TAG_BYTE_LENGTH,
    });
    decipher.setAAD(input.aad);
    decipher.setAuthTag(input.tag);
    return Buffer.concat([decipher.update(input.ciphertext), decipher.final()]);
  } catch {
    throw new CryptoError("DECRYPT_FAILED", "Ciphertext authentication failed");
  }
}
