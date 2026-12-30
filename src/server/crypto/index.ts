// T2.3 — Public entry point for MediClarity envelope encryption.

export { buildAad, buildAadBuffer } from "./aad.ts";
export {
  DEFAULT_BLIND_INDEX_DOMAIN,
  blindIndex,
  constantTimeEqual,
  deriveBlindIndexKey,
  normalizeBlindIndexInput,
} from "./blind-index.ts";
export { DekCache } from "./cache.ts";
export type { CachedDek, DekCacheOptions } from "./cache.ts";
export { decryptAes256Gcm, encryptAes256Gcm } from "./cipher.ts";
export type { EncryptResult } from "./cipher.ts";
export { EnvelopeCrypto } from "./envelope.ts";
export type { EnvelopeCryptoOptions } from "./envelope.ts";
export {
  decodeBase64UrlStrict,
  encodeBase64Url,
  formatCiphertext,
  parseCiphertext,
} from "./format.ts";
export { InMemoryKeyRingStore, MongoKeyRingStore } from "./keyring.ts";
export type { KeyRingModelLike } from "./keyring.ts";
export {
  AwsKmsSdkAdapter,
  DEFAULT_AWS_KMS_REGION,
  createAwsKmsClientLike,
  createAwsKmsClientLikeFromEnv,
} from "./aws-kms-adapter.ts";
export type {
  AwsKmsCommandSender,
  AwsKmsCredentials,
  CreateAwsKmsClientLikeFromEnvOptions,
  CreateAwsKmsClientLikeOptions,
} from "./aws-kms-adapter.ts";
export { AwsKms, LocalKms, VaultTransitKms, createKmsFromEnv } from "./kms.ts";
export type {
  AwsKmsClientLike,
  AwsKmsOptions,
  CreateKmsOptions,
  LocalKmsOptions,
  VaultTransitKmsOptions,
} from "./kms.ts";
export {
  AUTH_TAG_BYTE_LENGTH,
  CIPHERTEXT_VERSION,
  CryptoError,
  DEFAULT_DEK_CACHE_MAX_ENTRIES,
  DEFAULT_VAULT_TIMEOUT_MS,
  DEK_ALGORITHM,
  DEK_BYTE_LENGTH,
  MAX_DEK_CACHE_TTL_MS,
  NONCE_BYTE_LENGTH,
  zeroize,
} from "./types.ts";
export type {
  AadContext,
  CryptoErrorCode,
  KeyRingEntry,
  KeyRingStore,
  KmsContext,
  KmsProvider,
  ParsedCiphertext,
} from "./types.ts";
