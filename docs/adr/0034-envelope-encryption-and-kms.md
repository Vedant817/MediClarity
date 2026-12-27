# 0034. Application-level envelope encryption and KMS abstraction

- Status: Accepted (library landed; repository wiring in T2.4, migration in T2.5, prod KMS provisioning via HUMAN_ACTIONS)
- Date: 2026-12-26
- Phase/Task: P2 / T2.3

## Context

MediClarity currently stores PHI fields (OCR text, summaries, conversations, medications, appointment notes, lab original text) in MongoDB as plaintext, creating blast-radius exposure on database dump, backup leak, or insider read (playbook risk L-03). DPDP Act expectations and upcoming design-partner pilots require encryption at rest with tenant isolation, key rotation, and provable crypto-shredding during account erasure (T2.15).

Non-negotiables and constraints:

- No homemade cryptography; standard Node `crypto` AES-256-GCM with unique 96-bit random nonces per encryption.
- Must remain database-agnostic to survive a potential future PostgreSQL migration without re-architecting encryption.
- Must run in standalone MongoDB (no multi-document transactions, per ADR-0033) for local development and integration tests.
- Must support self-hosted India-resident key management (Vault / OpenBao Transit) or AWS KMS (`ap-south-1`), with a local dev/test KMS that fails closed in production.
- No new npm dependencies in T2.3; AWS KMS is wired via a minimal injectable client interface.
- All configuration reads must flow through `serverEnv` (`src/lib/env.ts`); key material and plaintext must never be logged or echoed in errors.

## Decision

Adopt **application-level envelope encryption** in `src/server/crypto/` with per-tenant 256-bit Data Encryption Keys (DEKs) wrapped by a Key Encryption Key (KEK) behind a `KmsProvider` interface:

1. **Cipher & AAD:** AES-256-GCM via `node:crypto` with a fresh 96-bit CSPRNG nonce (`randomBytes(12)`) on every encryption, 128-bit authentication tag, and canonical AAD bound to `${orgId}|${collection}|${field}|${docId}|${schemaVersion}`. Delimiter and control characters (`|`, `\0`, `\r`, `\n`) are rejected in AAD segments to prevent tuple collisions.
2. **Versioned ciphertext format:** `v1.<kekId>.<dekVersion>.<nonce>.<ct>.<tag>` where `kekId` (UTF-8), `nonce` (12 bytes), `ct` (0+ bytes), and `tag` (16 bytes) are canonical unpadded base64url segments, and `dekVersion` is a positive decimal integer without leading zeros. Strict decoding rejects wrong segment counts, unsupported versions, non-canonical base64url padding/trailing bits, and wrong nonce/tag lengths. `kekId` is encoded as base64url so AWS ARNs and Vault key paths round-trip cleanly without breaking `.` delimiters.
3. **KMS abstraction (`KmsProvider`):**
   - `LocalKms`: AES-256-GCM wrapping with `serverEnv.LOCAL_KMS_MASTER_KEY` (32-byte hex/base64/base64url). Dev/test only; refuses construction and every `wrap`/`unwrap` call when `NODE_ENV === "production"`.
   - `VaultTransitKms`: Calls HashiCorp Vault / OpenBao Transit HTTP API (`POST /v1/transit/encrypt/<key>` and `/decrypt/<key>`) with `X-Vault-Token`, optional `X-Vault-Namespace`, `redirect: "error"`, configurable `AbortSignal.timeout`, and optional `context` only when `useDerivedContext` is enabled (`derived=true` keys). Requires `https://` in production.
   - `AwsKms`: Wraps an injectable `AwsKmsClientLike` contract (`encrypt`/`decrypt`) and reads `AWS_KMS_KEY_ID` / `AWS_KMS_REGION` (target `ap-south-1`). Adding `@aws-sdk/client-kms` happens at deployment wiring time:

     ```ts
     import { DecryptCommand, EncryptCommand, KMSClient } from "@aws-sdk/client-kms";
     import { AwsKms } from "@/server/crypto";
     import { serverEnv } from "@/lib/env";

     const sdk = new KMSClient({ region: serverEnv.AWS_KMS_REGION ?? "ap-south-1" });
     const kms = new AwsKms({
       client: {
         encrypt: (input) => sdk.send(new EncryptCommand(input)),
         decrypt: (input) => sdk.send(new DecryptCommand(input)),
       },
     });
     ```

4. **KeyRing persistence (`KeyRingStore` & `src/models/keyRing.ts`):** Only KMS-wrapped DEKs are stored in the `keyrings` collection (unique compound index `{ tenantId: 1, dekVersion: 1 }`). Rotation (`rotateDek`) generates a new 256-bit DEK, wraps it, inserts the new `active` version **first**, and then marks older versions (`dekVersion < newVersion`) as `retired`. This avoids needing multi-document transactions on standalone MongoDB while never leaving a tenant with zero active keys.
5. **Bounded LRU DEK cache (`DekCache`):** In-memory LRU keyed by `(tenantId, dekVersion)` holding `{ kekId, dek }`, with a hard-enforced 5-minute maximum TTL, configurable `maxEntries`, copy-on-read/write isolation, `invalidateTenant(tenantId)`, `clear()`, and best-effort buffer zeroization (`fill(0)`) on eviction, expiry, invalidation, and clear. Storing `kekId` alongside the cached DEK ensures tampered `kekId` segments are rejected even on warm-cache decrypts.
6. **Rotation & lazy re-encryption:** `isCurrentVersion(ciphertext, tenantId)` and `reencryptIfStale(...)` allow repositories (T2.4) to re-encrypt old-version ciphertexts on write while keeping retired DEKs available to decrypt historical records.
7. **Crypto-shredding:** `shredTenant(tenantId)` invalidates the tenant's LRU cache entries before and after deleting all `KeyRing` records for `tenantId`, closing the read-during-delete race and rendering remaining ciphertexts (including backups) permanently unreadable.
8. **Blind indexes:** `blindIndex(tenantKey, value, domain?)` computes domain-separated HMAC-SHA256 over NFC-normalized, trimmed, lowercased text. `deriveBlindIndexKey` uses HKDF-SHA256 (defaulting to DEK version 1 in `EnvelopeCrypto.deriveBlindIndexKey` so equality indexes stay stable across DEK rotations). Comparisons use `constantTimeEqual` backed by `node:crypto.timingSafeEqual`.

## Alternatives considered

1. **MongoDB CSFLE / Queryable Encryption (QE)** — why not: Automatic encryption requires Atlas or MongoDB Enterprise (`mongocryptd` / crypt_shared library), locking us into MongoDB-specific operational tooling. Explicit encryption still requires `mongodb-client-encryption` native bindings and ties our encryption layer to MongoDB rather than surviving a future Postgres migration. QE's range/equality queries also carry index storage overhead and schema constraints we do not need once numeric trend fields are addressed in T2.4.
2. **Database-level TDE only (WiredTiger encryption at rest / disk encryption)** — why not: TDE protects only against physical disk theft and stolen snapshots; any DB credential leak, SQL/NoSQL injection, backup export, or insider read returns plaintext PHI, and TDE provides no per-tenant crypto-shredding.
3. **KMS direct encryption of every PHI field (no DEK layer)** — why not: Unacceptable network latency, rate limits, and per-call billing at field granularity; also prevents local <1 ms encryption/decryption.

## Trade-offs

- **Gained:** DB-agnostic ciphertext format; per-tenant isolation and instant crypto-shredding (including backups); offline-capable field decryption via bounded LRU cache (<0.1 ms measured locally for 10 KB); zero new npm dependencies in T2.3; seamless migration path from local dev to self-hosted OpenBao/Vault or AWS KMS (`ap-south-1`).
- **Given up:** Ad-hoc server-side substring/range queries on encrypted fields (mitigated with HMAC blind indexes for exact equality and explicit plaintext/encrypted split decisions in T2.4); application-tier CPU and memory overhead for DEK caching; multi-instance cache invalidation lag (up to the 5-minute TTL unless paired with pub/sub invalidation in production).

## Drawbacks / risks

- **DEK cache TTL window on shred:** In a multi-replica deployment, another server process may hold a shredded tenant's DEK in memory for up to 5 minutes after `shredTenant` runs unless an invalidation broadcast (e.g., Valkey/Redis pub/sub) is added alongside erasure (T2.15).
- **Blind index key stability & correlation:** Deriving blind-index keys from DEK v1 keeps lookups stable across rotations, but a tenant whose DEK v1 is compromised or intentionally re-keyed needs an index backfill job. Blind indexes still leak equality across rows within a tenant.
- **Plaintext memory residency in JS:** Node.js `Buffer.fill(0)` is best-effort; immutable UTF-8 JS strings and GC copies cannot be guaranteed zeroed. We still zeroize mutable key buffers promptly.
- **Backup recovery vs. shred:** Deleting `KeyRing` rows is irreversible by design; accidental invocation destroys tenant data permanently. Production erasure (T2.15) must require explicit authorization and audit tombstones.
- **Vault/OpenBao availability:** Cold-cache reads fail closed if KMS is unreachable. Production needs HA deployment, timeouts, and readiness monitoring.
- **No `KeyRing` TTL/re-encryption background job yet:** Retired DEKs accumulate until a background re-encrypt job (T2.4/T2.5 follow-up) confirms zero remaining rows reference old versions.

## Reversibility (cost to undo)

Moderate before T2.4/T2.5: T2.3 introduces a self-contained library and empty `keyrings` collection, so rolling back is trivial. Once T2.4/T2.5 encrypt production documents, switching to CSFLE/QE or another cipher requires a batched decrypt-and-re-encrypt migration over all encrypted collections; switching KMS providers (e.g., OpenBao <-> AWS KMS) is cheap because only the `KeyRing.wrappedDek` column needs re-wrapping without touching document ciphertexts.

## Follow-ups (tasks/findings created)

- **Request (`docs/security/DATA_INVENTORY.md`):** Add the new `keyrings` collection paths (`tenantId`, `dekVersion`, `kekId`, `wrappedDek`, `algorithm`, `status`, `rotatedAt`, `_id`, `createdAt`, `updatedAt`, `__v`) and erasure mapping (`tenantId` via crypto-shred).
- **T2.4:** Wire `EnvelopeCrypto` into repositories (`src/server/repositories/*`) and decide which `LabResult` fields stay plaintext for trend queries.
- **T2.5:** Implement batched resumable migration encrypting existing plaintext PHI.
- **T2.15:** Wire `shredTenant(tenantId)` into `ErasureJob` and add multi-replica cache invalidation (e.g., Valkey pub/sub) plus backup expiry verification.
- **HUMAN_ACTIONS:** Provision production KMS (self-hosted OpenBao/Vault HA or AWS KMS key in `ap-south-1`), credentials, and rotation runbook before serving real PHI.
- **Follow-up:** Background re-encryption job to retire/prune old `KeyRing` versions once all ciphertexts advance to the active `dekVersion`, plus `@aws-sdk/client-kms` wiring if AWS KMS is selected.
