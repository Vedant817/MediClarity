// In-memory token-bucket rate limiting (Goal 6/7): per key (user id or
// hashed IP), burstable up to `capacity`, refilling continuously.
// Per-instance state by design (single-server deployment today); the
// durable abuse backstop remains quotas + Clerk bot protection. Keys are
// caller-supplied identifiers - never store raw IPs in persistent logs.
type Bucket = { tokens: number; updatedAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

export function rateLimit(
  key: string,
  opts: { capacity: number; refillPerMinute: number },
): { ok: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket) {
    if (buckets.size >= MAX_BUCKETS) {
      // Evict the oldest bucket to bound memory under key churn.
      const oldest = buckets.keys().next().value;
      if (oldest) buckets.delete(oldest);
    }
    bucket = { tokens: opts.capacity, updatedAt: now };
    buckets.set(key, bucket);
  }
  const refill = ((now - bucket.updatedAt) / 60_000) * opts.refillPerMinute;
  bucket.tokens = Math.min(opts.capacity, bucket.tokens + refill);
  bucket.updatedAt = now;
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { ok: true, retryAfterSeconds: 0 };
  }
  const missing = 1 - bucket.tokens;
  return {
    ok: false,
    retryAfterSeconds: Math.ceil((missing / opts.refillPerMinute) * 60),
  };
}

/** Test hook: clear all buckets between cases. */
export function resetRateLimits(): void {
  buckets.clear();
}
