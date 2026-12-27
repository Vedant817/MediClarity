// T2.3 — Bounded in-memory LRU cache for unwrapped tenant DEKs.
//
// Enforces a hard 5-minute maximum TTL, LRU eviction at `maxEntries`,
// copy-on-read/write isolation, and best-effort buffer zeroization on expiry,
// eviction, tenant invalidation (crypto-shredding), and clear().

import {
  CryptoError,
  DEFAULT_DEK_CACHE_MAX_ENTRIES,
  DEK_BYTE_LENGTH,
  MAX_DEK_CACHE_TTL_MS,
  zeroize,
} from "./types.ts";

export interface CachedDek {
  tenantId: string;
  dekVersion: number;
  kekId: string;
  dek: Buffer;
}

interface InternalEntry extends CachedDek {
  expiresAt: number;
}

export interface DekCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

function cacheKey(tenantId: string, dekVersion: number): string {
  return `${tenantId}\0${dekVersion}`;
}

export class DekCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, InternalEntry>();
  private readonly tenantIndex = new Map<string, Set<string>>();

  constructor(options: DekCacheOptions = {}) {
    const ttlMs = options.ttlMs ?? MAX_DEK_CACHE_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_DEK_CACHE_TTL_MS) {
      throw new CryptoError(
        "INVALID_CONFIG",
        `DEK cache TTL must be between 1ms and ${MAX_DEK_CACHE_TTL_MS}ms`,
      );
    }
    const maxEntries = options.maxEntries ?? DEFAULT_DEK_CACHE_MAX_ENTRIES;
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new CryptoError("INVALID_CONFIG", "DEK cache maxEntries must be a positive integer");
    }
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  get(tenantId: string, dekVersion: number): CachedDek | null {
    const key = cacheKey(tenantId, dekVersion);
    const entry = this.entries.get(key);
    if (!entry) return null;

    if (this.now() >= entry.expiresAt) {
      this.deleteKey(key);
      return null;
    }

    // Refresh LRU position by deleting and reinserting at the tail.
    this.entries.delete(key);
    this.entries.set(key, entry);

    return {
      tenantId: entry.tenantId,
      dekVersion: entry.dekVersion,
      kekId: entry.kekId,
      dek: Buffer.from(entry.dek),
    };
  }

  set(tenantId: string, dekVersion: number, kekId: string, dek: Uint8Array): void {
    if (dek.byteLength !== DEK_BYTE_LENGTH) {
      throw new CryptoError("INVALID_KEY", `DEK must be ${DEK_BYTE_LENGTH} bytes`);
    }
    const key = cacheKey(tenantId, dekVersion);
    if (this.entries.has(key)) {
      this.deleteKey(key);
    }

    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.deleteKey(oldest);
    }

    const entry: InternalEntry = {
      tenantId,
      dekVersion,
      kekId,
      dek: Buffer.from(dek),
      expiresAt: this.now() + this.ttlMs,
    };
    this.entries.set(key, entry);
    let keys = this.tenantIndex.get(tenantId);
    if (!keys) {
      keys = new Set<string>();
      this.tenantIndex.set(tenantId, keys);
    }
    keys.add(key);
  }

  invalidateTenant(tenantId: string): number {
    const keys = this.tenantIndex.get(tenantId);
    if (!keys) return 0;
    const snapshot = [...keys];
    for (const key of snapshot) {
      this.deleteKey(key);
    }
    this.tenantIndex.delete(tenantId);
    return snapshot.length;
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      zeroize(entry.dek);
    }
    this.entries.clear();
    this.tenantIndex.clear();
  }

  private deleteKey(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    zeroize(entry.dek);
    this.entries.delete(key);
    const keys = this.tenantIndex.get(entry.tenantId);
    if (keys) {
      keys.delete(key);
      if (keys.size === 0) this.tenantIndex.delete(entry.tenantId);
    }
  }
}
