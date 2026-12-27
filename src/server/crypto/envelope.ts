// T2.3 — High-level per-tenant envelope encryption service.
//
// Combines AES-256-GCM, versioned ciphertexts (`v1.<kekId>.<dekVersion>.<nonce>.<ct>.<tag>`),
// KMS wrapping/unwrapping, KeyRing persistence, bounded LRU DEK caching
// (<= 5 min TTL), key rotation, lazy re-encrypt helpers, and crypto-shredding.

import { randomBytes } from "node:crypto";

import { buildAadBuffer } from "./aad.ts";
import { constantTimeEqual, deriveBlindIndexKey as deriveSubkey } from "./blind-index.ts";
import { DekCache } from "./cache.ts";
import { decryptAes256Gcm, encryptAes256Gcm } from "./cipher.ts";
import { formatCiphertext, parseCiphertext } from "./format.ts";
import {
  CryptoError,
  DEK_ALGORITHM,
  DEK_BYTE_LENGTH,
  assertNonEmptyIdentifier,
  zeroize,
} from "./types.ts";
import type { AadContext, KeyRingEntry, KeyRingStore, KmsProvider } from "./types.ts";

export interface EnvelopeCryptoOptions {
  kms: KmsProvider;
  keyRing: KeyRingStore;
  cache?: DekCache;
  maxCacheTtlMs?: number;
  maxCacheEntries?: number;
  now?: () => number;
}

interface ResolvedDek {
  dekVersion: number;
  kekId: string;
  dek: Buffer;
}

export class EnvelopeCrypto {
  private readonly kms: KmsProvider;
  private readonly keyRing: KeyRingStore;
  private readonly cache: DekCache;
  private readonly now: () => number;

  constructor(options: EnvelopeCryptoOptions) {
    this.kms = options.kms;
    this.keyRing = options.keyRing;
    this.now = options.now ?? Date.now;
    this.cache =
      options.cache ??
      new DekCache({
        ttlMs: options.maxCacheTtlMs,
        maxEntries: options.maxCacheEntries,
        now: this.now,
      });
  }

  /** Encrypt plaintext bytes or UTF-8 string under the tenant's active DEK. */
  async encrypt(
    tenantId: string,
    plaintext: string | Uint8Array,
    aadContext: AadContext,
  ): Promise<string> {
    assertTenantMatches(tenantId, aadContext);
    const aad = buildAadBuffer(aadContext);
    const input =
      typeof plaintext === "string"
        ? Buffer.from(plaintext, "utf8")
        : Buffer.from(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength);

    const active = await this.getOrCreateActiveDek(tenantId);
    try {
      const { nonce, ciphertext, tag } = encryptAes256Gcm({
        key: active.dek,
        plaintext: input,
        aad,
      });
      return formatCiphertext({
        kekId: active.kekId,
        dekVersion: active.dekVersion,
        nonce,
        ciphertext,
        tag,
      });
    } finally {
      zeroize(active.dek);
    }
  }

  /** Decrypt a versioned ciphertext into raw plaintext bytes. */
  async decrypt(tenantId: string, encoded: string, aadContext: AadContext): Promise<Buffer> {
    assertTenantMatches(tenantId, aadContext);
    const aad = buildAadBuffer(aadContext);
    const parsed = parseCiphertext(encoded);
    const keyMaterial = await this.getDekForVersion(tenantId, parsed.dekVersion);
    try {
      if (!constantTimeEqual(parsed.kekId, keyMaterial.kekId)) {
        throw new CryptoError(
          "KEK_MISMATCH",
          "Ciphertext kekId does not match tenant KeyRing record",
        );
      }
      return decryptAes256Gcm({
        key: keyMaterial.dek,
        nonce: parsed.nonce,
        ciphertext: parsed.ciphertext,
        tag: parsed.tag,
        aad,
      });
    } finally {
      zeroize(keyMaterial.dek);
    }
  }

  /** Decrypt a versioned ciphertext into a UTF-8 string. */
  async decryptString(tenantId: string, encoded: string, aadContext: AadContext): Promise<string> {
    const plaintext = await this.decrypt(tenantId, encoded, aadContext);
    try {
      return plaintext.toString("utf8");
    } finally {
      zeroize(plaintext);
    }
  }

  /**
   * Generate and persist a new active DEK version for `tenantId`.
   * Prior wrapped DEKs stay in the KeyRing as `retired` so historical
   * ciphertexts remain readable until re-encrypted.
   */
  async rotateDek(tenantId: string): Promise<KeyRingEntry> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const current = await this.keyRing.getActive(tenantId);
    const nextVersion = current ? current.dekVersion + 1 : 1;
    const rawDek = randomBytes(DEK_BYTE_LENGTH);
    try {
      const wrappedDek = await this.kms.wrap(rawDek, {
        orgId: tenantId,
        dekVersion: nextVersion,
        purpose: "dek",
      });
      const entry = await this.keyRing.insertActiveVersion({
        tenantId,
        dekVersion: nextVersion,
        kekId: this.kms.keyId,
        wrappedDek,
        algorithm: DEK_ALGORITHM,
        createdAt: new Date(this.now()),
      });
      this.cache.set(tenantId, entry.dekVersion, entry.kekId, rawDek);
      return entry;
    } finally {
      zeroize(rawDek);
    }
  }

  /**
   * Returns true only when `encoded` parses strictly and matches the tenant's
   * currently active `dekVersion` and `kekId`. Supports lazy re-encrypt-on-write.
   */
  async isCurrentVersion(encoded: string, tenantId: string): Promise<boolean> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const parsed = parseCiphertext(encoded);
    const active = await this.keyRing.getActive(tenantId);
    if (!active) return false;
    return parsed.dekVersion === active.dekVersion && constantTimeEqual(parsed.kekId, active.kekId);
  }

  /** Re-encrypt a ciphertext only if it is not already on the tenant's active DEK version. */
  async reencryptIfStale(
    tenantId: string,
    encoded: string,
    aadContext: AadContext,
  ): Promise<{ ciphertext: string; rotated: boolean }> {
    assertTenantMatches(tenantId, aadContext);
    if (await this.isCurrentVersion(encoded, tenantId)) {
      return { ciphertext: encoded, rotated: false };
    }
    const plaintext = await this.decrypt(tenantId, encoded, aadContext);
    try {
      const ciphertext = await this.encrypt(tenantId, plaintext, aadContext);
      return { ciphertext, rotated: true };
    } finally {
      zeroize(plaintext);
    }
  }

  /**
   * Crypto-shred a tenant: delete every KeyRing entry for `tenantId` and evict
   * all cached DEKs for that tenant so subsequent decrypts fail.
   */
  async shredTenant(tenantId: string): Promise<{ deletedCount: number }> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    this.cache.invalidateTenant(tenantId);
    try {
      const deletedCount = await this.keyRing.deleteTenant(tenantId);
      return { deletedCount };
    } finally {
      // Evict a second time to close any read that raced with deletion.
      this.cache.invalidateTenant(tenantId);
    }
  }

  /**
   * Derive a domain-separated 32-byte blind-index key from a specific tenant
   * DEK version (defaults to version 1 so equality indexes stay stable across
   * data-encryption key rotations).
   */
  async deriveBlindIndexKey(tenantId: string, dekVersion = 1): Promise<Buffer> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const material = await this.getDekForVersion(tenantId, dekVersion);
    try {
      return deriveSubkey(material.dek);
    } finally {
      zeroize(material.dek);
    }
  }

  /** Evict all cached DEKs for a single tenant (e.g., on revocation notice). */
  invalidateTenantCache(tenantId: string): number {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    return this.cache.invalidateTenant(tenantId);
  }

  /** Clear the entire in-memory DEK cache and zeroize cached buffers. */
  clearCache(): void {
    this.cache.clear();
  }

  private async getOrCreateActiveDek(tenantId: string): Promise<ResolvedDek> {
    const existing = await this.keyRing.getActive(tenantId);
    if (existing) {
      return this.unwrapEntryWithCache(existing);
    }

    const rawDek = randomBytes(DEK_BYTE_LENGTH);
    try {
      const wrappedDek = await this.kms.wrap(rawDek, {
        orgId: tenantId,
        dekVersion: 1,
        purpose: "dek",
      });
      const entry = await this.keyRing.insertActiveVersion({
        tenantId,
        dekVersion: 1,
        kekId: this.kms.keyId,
        wrappedDek,
        algorithm: DEK_ALGORITHM,
        createdAt: new Date(this.now()),
      });
      this.cache.set(tenantId, entry.dekVersion, entry.kekId, rawDek);
      return {
        dekVersion: entry.dekVersion,
        kekId: entry.kekId,
        dek: Buffer.from(rawDek),
      };
    } catch (error) {
      if (error instanceof CryptoError && error.code === "VERSION_CONFLICT") {
        const winner = await this.keyRing.getActive(tenantId);
        if (winner) return this.unwrapEntryWithCache(winner);
      }
      throw error;
    } finally {
      zeroize(rawDek);
    }
  }

  private async getDekForVersion(tenantId: string, dekVersion: number): Promise<ResolvedDek> {
    const cached = this.cache.get(tenantId, dekVersion);
    if (cached) {
      return {
        dekVersion: cached.dekVersion,
        kekId: cached.kekId,
        dek: cached.dek,
      };
    }
    const entry = await this.keyRing.getVersion(tenantId, dekVersion);
    if (!entry) {
      throw new CryptoError("KEY_NOT_FOUND", "No DEK found for the requested tenant and version");
    }
    return this.unwrapEntryWithCache(entry);
  }

  private async unwrapEntryWithCache(entry: KeyRingEntry): Promise<ResolvedDek> {
    const cached = this.cache.get(entry.tenantId, entry.dekVersion);
    if (cached && constantTimeEqual(cached.kekId, entry.kekId)) {
      return {
        dekVersion: cached.dekVersion,
        kekId: cached.kekId,
        dek: cached.dek,
      };
    }
    const unwrapped = await this.kms.unwrap(entry.wrappedDek, entry.kekId, {
      orgId: entry.tenantId,
      dekVersion: entry.dekVersion,
      purpose: "dek",
    });
    const dek = Buffer.from(unwrapped);
    zeroize(unwrapped);
    if (dek.byteLength !== DEK_BYTE_LENGTH) {
      zeroize(dek);
      throw new CryptoError("DECRYPT_FAILED", "Unwrapped DEK has invalid length");
    }
    this.cache.set(entry.tenantId, entry.dekVersion, entry.kekId, dek);
    return {
      dekVersion: entry.dekVersion,
      kekId: entry.kekId,
      dek,
    };
  }
}

function assertTenantMatches(tenantId: string, aadContext: AadContext): void {
  assertNonEmptyIdentifier(tenantId, "tenantId");
  if (!constantTimeEqual(tenantId, aadContext.orgId)) {
    throw new CryptoError("TENANT_MISMATCH", "AAD orgId must match tenantId");
  }
}
