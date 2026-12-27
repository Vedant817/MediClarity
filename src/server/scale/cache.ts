// T9.4 - Tenant-prefixed cache keys and bounded cache stores.
//
// Every key is built here and nowhere else. Tenant keys always have the
// shape `t:<orgId>:<namespace>:<key>`; a global key can only be built for
// an allowlisted non-PHI namespace and has the shape `g:<namespace>:<key>`.
// Segments containing a colon, whitespace, a control character, a wildcard,
// a path separator, or a traversal sequence are rejected by throwing, so a
// caller-supplied segment can never smuggle one tenant's entry into
// another tenant's prefix (no cross-tenant collision by construction).
//
// Callers derive `orgId` server-side from the verified session/API key
// (never from client input) before calling these helpers.

export const GLOBAL_CACHE_NAMESPACES = ["catalog", "analytes", "branding", "domain_org"] as const;
export type GlobalCacheNamespace = (typeof GLOBAL_CACHE_NAMESPACES)[number];

export const DEFAULT_CACHE_MAX_ENTRIES = 10_000;
export const MAX_CACHE_KEY_SEGMENT_LENGTH = 128;

const UNSAFE_SEGMENT_CHARS = /[\s:\/\\*?[\]\u0000-\u001F\u007F]/u;
const UNSAFE_PREFIX_CHARS = /[\s*?[\]\\\u0000-\u001F\u007F]/u;

/** Validate one cache-key segment. Throws TypeError on any unsafe input. */
export function assertSafeCacheSegment(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_CACHE_KEY_SEGMENT_LENGTH ||
    value !== value.trim() ||
    UNSAFE_SEGMENT_CHARS.test(value) ||
    value.includes("..") ||
    value === "."
  ) {
    throw new TypeError(
      `${label} must be a non-empty string of at most ${MAX_CACHE_KEY_SEGMENT_LENGTH} chars ` +
        `with no colon, whitespace, control, wildcard, separator, or traversal characters`,
    );
  }
  return value;
}

/**
 * Build a tenant-scoped cache key: `t:<orgId>:<namespace>:<key>`.
 * Throws on malformed segments so cross-tenant collision is impossible.
 */
export function tenantCacheKey(orgId: string, namespace: string, key: string): string {
  const org = assertSafeCacheSegment(orgId, "orgId");
  const ns = assertSafeCacheSegment(namespace, "namespace");
  const item = assertSafeCacheSegment(key, "key");
  return `t:${org}:${ns}:${item}`;
}

/**
 * Build a global (non-tenant) cache key: `g:<namespace>:<key>`.
 * The namespace must be one of the allowlisted non-PHI namespaces; anything
 * tenant- or patient-specific must use `tenantCacheKey` instead.
 */
export function globalCacheKey(namespace: GlobalCacheNamespace, key: string): string {
  if (!(GLOBAL_CACHE_NAMESPACES as readonly string[]).includes(namespace)) {
    throw new TypeError(
      `global cache namespace must be one of: ${GLOBAL_CACHE_NAMESPACES.join(", ")}`,
    );
  }
  const ns = assertSafeCacheSegment(namespace, "namespace");
  const item = assertSafeCacheSegment(key, "key");
  return `g:${ns}:${item}`;
}

/** Tenant prefix for whole-tenant invalidation: `t:<orgId>:`. */
export function tenantCachePrefix(orgId: string): string {
  return `t:${assertSafeCacheSegment(orgId, "orgId")}:`;
}

/** Tenant+namespace prefix for namespace invalidation: `t:<orgId>:<ns>:`. */
export function tenantNamespacePrefix(orgId: string, namespace: string): string {
  return `t:${assertSafeCacheSegment(orgId, "orgId")}:${assertSafeCacheSegment(namespace, "namespace")}:`;
}

/**
 * Minimal async Redis-like store. A production adapter wraps Valkey/Redis
 * (GET / SET PX / DEL / SCAN+DEL by prefix); `InMemoryCacheStore` below is
 * the bounded fallback for single-process/dev use.
 */
export interface CacheStore {
  get(key: string): Promise<unknown | null>;
  set(key: string, value: unknown, ttlMs?: number): Promise<void>;
  /** Deletes one key; resolves to the number of keys removed (0 or 1). */
  del(key: string): Promise<number>;
  /** Deletes every key starting with `prefix`; resolves to the count removed. */
  delByPrefix(prefix: string): Promise<number>;
}

export interface InMemoryCacheStoreOptions {
  maxEntries?: number;
  now?: () => number;
}

interface MemoryEntry {
  value: unknown;
  expiresAt: number | null;
}

function assertSafeStoreKey(key: unknown): string {
  if (typeof key !== "string" || key.length === 0 || /[\s\u0000-\u001F\u007F]/u.test(key)) {
    throw new TypeError(
      "cache key must be a non-empty string with no whitespace/control characters",
    );
  }
  return key;
}

function assertSafePrefix(prefix: unknown): string {
  if (typeof prefix !== "string" || prefix.length === 0 || UNSAFE_PREFIX_CHARS.test(prefix)) {
    throw new TypeError(
      "cache prefix must be non-empty with no whitespace, control, or wildcard characters",
    );
  }
  return prefix;
}

/**
 * Bounded in-memory store: per-entry TTL plus LRU eviction at `maxEntries`
 * (least-recently-used entry evicted first; `get` and `set` refresh recency).
 * Suitable for dev/single-process fallback, not as the multi-instance cache.
 */
export class InMemoryCacheStore implements CacheStore {
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, MemoryEntry>();

  constructor(options: InMemoryCacheStoreOptions = {}) {
    const maxEntries = options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES;
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError("maxEntries must be a positive integer");
    }
    this.maxEntries = maxEntries;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    this.purgeExpired();
    return this.entries.size;
  }

  async get(key: string): Promise<unknown | null> {
    const safeKey = assertSafeStoreKey(key);
    const entry = this.entries.get(safeKey);
    if (!entry) return null;
    if (this.expiresAtReached(entry)) {
      this.entries.delete(safeKey);
      return null;
    }
    // Refresh LRU position by re-inserting at the tail.
    this.entries.delete(safeKey);
    this.entries.set(safeKey, entry);
    return entry.value;
  }

  async set(key: string, value: unknown, ttlMs?: number): Promise<void> {
    const safeKey = assertSafeStoreKey(key);
    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new TypeError("ttlMs must be a positive number when provided");
    }
    this.purgeExpired();
    if (this.entries.has(safeKey)) this.entries.delete(safeKey);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(safeKey, {
      value,
      expiresAt: ttlMs === undefined ? null : this.now() + ttlMs,
    });
  }

  async del(key: string): Promise<number> {
    const safeKey = assertSafeStoreKey(key);
    const entry = this.entries.get(safeKey);
    if (!entry) return 0;
    this.entries.delete(safeKey);
    return this.expiresAtReached(entry) ? 0 : 1;
  }

  async delByPrefix(prefix: string): Promise<number> {
    const safePrefix = assertSafePrefix(prefix);
    this.purgeExpired();
    let removed = 0;
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(safePrefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
  }

  private expiresAtReached(entry: MemoryEntry): boolean {
    return entry.expiresAt !== null && this.now() >= entry.expiresAt;
  }

  private purgeExpired(): void {
    for (const [key, entry] of this.entries) {
      if (this.expiresAtReached(entry)) this.entries.delete(key);
    }
  }
}

/**
 * Tenant-aware facade over a {@link CacheStore}. All keys are built through
 * {@link tenantCacheKey}/{@link globalCacheKey} so callers cannot construct
 * a raw key that escapes its tenant or global-namespace boundary.
 * Values are stored by reference in the in-memory store; callers must not
 * mutate a cached value after `set` (treat cached values as immutable).
 */
export class TenantCache {
  private readonly store: CacheStore;

  constructor(store: CacheStore) {
    if (
      !store ||
      typeof store.get !== "function" ||
      typeof store.set !== "function" ||
      typeof store.del !== "function" ||
      typeof store.delByPrefix !== "function"
    ) {
      throw new TypeError("TenantCache requires a store with get/set/del/delByPrefix methods");
    }
    this.store = store;
  }

  async get<T = unknown>(orgId: string, namespace: string, key: string): Promise<T | null> {
    const value = await this.store.get(tenantCacheKey(orgId, namespace, key));
    return (value ?? null) as T | null;
  }

  async set(
    orgId: string,
    namespace: string,
    key: string,
    value: unknown,
    ttlMs?: number,
  ): Promise<void> {
    await this.store.set(tenantCacheKey(orgId, namespace, key), value, ttlMs);
  }

  async delete(orgId: string, namespace: string, key: string): Promise<number> {
    return this.store.del(tenantCacheKey(orgId, namespace, key));
  }

  /** Removes every entry belonging to this tenant only. */
  async invalidateTenant(orgId: string): Promise<number> {
    return this.store.delByPrefix(tenantCachePrefix(orgId));
  }

  /** Removes every entry for one tenant + namespace, nothing else. */
  async invalidateNamespace(orgId: string, namespace: string): Promise<number> {
    return this.store.delByPrefix(tenantNamespacePrefix(orgId, namespace));
  }

  async getGlobal<T = unknown>(namespace: GlobalCacheNamespace, key: string): Promise<T | null> {
    const value = await this.store.get(globalCacheKey(namespace, key));
    return (value ?? null) as T | null;
  }

  async setGlobal(
    namespace: GlobalCacheNamespace,
    key: string,
    value: unknown,
    ttlMs?: number,
  ): Promise<void> {
    await this.store.set(globalCacheKey(namespace, key), value, ttlMs);
  }

  async invalidateGlobalNamespace(namespace: GlobalCacheNamespace): Promise<number> {
    if (!(GLOBAL_CACHE_NAMESPACES as readonly string[]).includes(namespace)) {
      throw new TypeError(
        `global cache namespace must be one of: ${GLOBAL_CACHE_NAMESPACES.join(", ")}`,
      );
    }
    return this.store.delByPrefix(`g:${assertSafeCacheSegment(namespace, "namespace")}:`);
  }
}
