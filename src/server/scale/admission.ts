// T9.2/T9.8 - Backpressure, admission control, fairness, and cost-based
// hierarchical rate limiting (pure policy helpers; no I/O of their own).
//
// Design (playbook T9.2/T9.8):
// - Sync requests are shed with 503 + Retry-After when the estimated queue
//   wait already exceeds the SLO - the caller waits for nothing.
// - Async jobs are still accepted while the queue is deep, up to a per-org
//   in-flight cap; past the cap they get 429 + Retry-After. One lab's batch
//   therefore queues instead of starving everyone else.
// - Interactive consumer uploads run in their own lane and are selected
//   ahead of B2B batch queues; within a lane, weighted fair selecting by
//   `served / weight` guarantees no org with pending work starves.
// - Lab API limits are hierarchical (global -> org -> API key -> IP) and
//   charged in cost units (pages x modality factor x LLM-tier factor), not
//   raw request counts, so a 50-page scan costs more than a 1-page text call.
//
// These helpers enforce policy only. Queue depth/wait estimates, in-flight
// counts, and limiter state come from the queue/Redis layer in the caller;
// `orgId`/lane are always derived server-side, never trusted from a client.

export type AdmissionMode = "sync" | "async";
export type AdmissionLane = "consumer" | "b2b";

export const MAX_RETRY_AFTER_SECONDS = 60;
/** Retry-After used on a per-org in-flight cap denial (429). */
export const ORG_CAP_RETRY_AFTER_SECONDS = 5;

export interface AdmissionInput {
  /** Estimated wait in the target lane's queue, in milliseconds. */
  estimatedQueueWaitMs: number;
  /** Queue-wait SLO for sync admission, in milliseconds. */
  sloMs: number;
  /** Jobs currently in flight for this org. */
  orgInFlight: number;
  /** Per-org in-flight cap. `Number.POSITIVE_INFINITY` means uncapped. */
  orgCap: number;
  mode: AdmissionMode;
  /**
   * Server-derived lane. Defaults: sync -> "consumer", async -> "b2b".
   * The wait estimate must be the wait for this lane's queue.
   */
  lane?: AdmissionLane;
}

export type AdmissionResult =
  | { allow: true; lane: AdmissionLane }
  | { allow: false; httpStatus: 503 | 429; retryAfterSeconds: number; reason: string };

function assertFiniteAtLeast(label: string, value: unknown, min: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
    throw new TypeError(`${label} must be a finite number >= ${min}`);
  }
  return value;
}

function assertPositiveInteger(label: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive integer`);
  }
  return value;
}

/**
 * Decide whether a request/job may enter now.
 * Sync + wait over SLO -> 503 (Retry-After from the excess wait).
 * In-flight at/over the org cap -> 429. Async over-SLO alone still admits
 * (the job queues) up to the org cap.
 */
export function evaluateAdmission(input: AdmissionInput): AdmissionResult {
  const estimatedQueueWaitMs = assertFiniteAtLeast(
    "estimatedQueueWaitMs",
    input?.estimatedQueueWaitMs,
    0,
  );
  const sloMs = assertFiniteAtLeast("sloMs", input?.sloMs, 1);
  const orgInFlight = assertFiniteAtLeast("orgInFlight", input?.orgInFlight, 0);
  if (!Number.isSafeInteger(orgInFlight)) {
    throw new TypeError("orgInFlight must be an integer");
  }
  const orgCap = input?.orgCap;
  const capIsValid =
    orgCap === Number.POSITIVE_INFINITY ||
    (typeof orgCap === "number" && Number.isSafeInteger(orgCap) && orgCap >= 1);
  if (!capIsValid) {
    throw new TypeError("orgCap must be a positive integer or Number.POSITIVE_INFINITY");
  }
  if (input?.mode !== "sync" && input?.mode !== "async") {
    throw new TypeError('mode must be "sync" or "async"');
  }
  if (input.lane !== undefined && input.lane !== "consumer" && input.lane !== "b2b") {
    throw new TypeError('lane must be "consumer" or "b2b" when provided');
  }

  const lane: AdmissionLane = input.lane ?? (input.mode === "sync" ? "consumer" : "b2b");

  if (input.mode === "sync" && estimatedQueueWaitMs > sloMs) {
    const excessSeconds = Math.ceil((estimatedQueueWaitMs - sloMs) / 1000);
    return {
      allow: false,
      httpStatus: 503,
      retryAfterSeconds: Math.min(Math.max(excessSeconds, 1), MAX_RETRY_AFTER_SECONDS),
      reason: "QUEUE_WAIT_EXCEEDS_SLO",
    };
  }

  if (orgInFlight >= orgCap) {
    return {
      allow: false,
      httpStatus: 429,
      retryAfterSeconds: ORG_CAP_RETRY_AFTER_SECONDS,
      reason: "ORG_IN_FLIGHT_CAP_EXCEEDED",
    };
  }

  return { allow: true, lane };
}

// --- Weighted fair selection across org queues (T9.2) ----------------------

export interface FairQueue {
  /** Server-derived org identifier. */
  orgId: string;
  /** Relative share weight (must be > 0). Defaults to 1. */
  weight?: number;
  /** Pending jobs in this org's queue. Defaults to 1 when omitted. */
  pending?: number;
  /** Jobs already dispatched for this org in the current epoch. Defaults to 0. */
  served?: number;
  /** Defaults to "b2b"; only an explicit "consumer" joins the priority lane. */
  lane?: AdmissionLane;
}

export interface FairQueueSelection {
  orgId: string;
  lane: AdmissionLane;
  index: number;
}

interface ValidatedFairQueue extends FairQueueSelection {
  weight: number;
  pending: number;
  served: number;
}

function validateFairQueue(queue: FairQueue, index: number): ValidatedFairQueue {
  if (!queue || typeof queue !== "object") {
    throw new TypeError(`queues[${index}] must be an object`);
  }
  const { orgId } = queue;
  if (
    typeof orgId !== "string" ||
    orgId.length === 0 ||
    orgId !== orgId.trim() ||
    /[\s\u0000-\u001F\u007F]/u.test(orgId)
  ) {
    throw new TypeError(
      `queues[${index}].orgId must be a non-empty string with no whitespace/control characters`,
    );
  }
  const weight = queue.weight ?? 1;
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
    throw new TypeError(`queues[${index}].weight must be a finite number > 0`);
  }
  const pending = queue.pending ?? 1;
  if (typeof pending !== "number" || !Number.isSafeInteger(pending) || pending < 0) {
    throw new TypeError(`queues[${index}].pending must be a non-negative integer`);
  }
  const served = queue.served ?? 0;
  if (typeof served !== "number" || !Number.isFinite(served) || served < 0) {
    throw new TypeError(`queues[${index}].served must be a finite number >= 0`);
  }
  const lane = queue.lane ?? "b2b";
  if (lane !== "consumer" && lane !== "b2b") {
    throw new TypeError(`queues[${index}].lane must be "consumer" or "b2b"`);
  }
  return { orgId, lane, index, weight, pending, served };
}

function pickFairest(candidates: ValidatedFairQueue[]): ValidatedFairQueue {
  let best = candidates[0] as ValidatedFairQueue;
  for (const candidate of candidates.slice(1)) {
    const bestShare = best.served / best.weight;
    const candidateShare = candidate.served / candidate.weight;
    if (
      candidateShare < bestShare ||
      (candidateShare === bestShare && candidate.weight > best.weight)
    ) {
      best = candidate;
    }
    // Equal share and weight: the earlier queue in the array wins (stable).
  }
  return best;
}

/**
 * Weighted round-robin pick across org queues.
 *
 * Consumer-lane queues are served before B2B queues (interactive uploads
 * never wait behind a lab batch). Within a lane the queue with the lowest
 * `served / weight` ratio wins, so orgs receive shares proportional to
 * their weights and a queue with 100 pending jobs cannot starve a queue
 * with 1: the caller increments the winner's `served` (or uses
 * {@link WeightedFairQueueSelector}) and calls again.
 * Returns null when no queue has pending work.
 */
export function weightedFairSelect(queues: readonly FairQueue[]): FairQueueSelection | null {
  if (!Array.isArray(queues)) {
    throw new TypeError("queues must be an array");
  }
  const validated = queues.map((queue, index) => validateFairQueue(queue, index));
  const seen = new Set<string>();
  for (const queue of validated) {
    if (seen.has(queue.orgId)) {
      throw new TypeError(`duplicate queue for orgId "${queue.orgId}"`);
    }
    seen.add(queue.orgId);
  }
  const eligible = validated.filter((queue) => queue.pending > 0);
  if (eligible.length === 0) return null;
  const consumer = eligible.filter((queue) => queue.lane === "consumer");
  const pool = consumer.length > 0 ? consumer : eligible;
  const winner = pickFairest(pool);
  return { orgId: winner.orgId, lane: winner.lane, index: winner.index };
}

/**
 * Stateful convenience wrapper: keeps per-org dispatched counts so repeated
 * `select` calls rotate fairly without the caller tracking `served`.
 * Counts for orgs absent from a call are pruned (bounded by the queue set).
 */
export class WeightedFairQueueSelector {
  private readonly servedCounts = new Map<string, number>();

  select(queues: readonly FairQueue[]): FairQueueSelection | null {
    if (!Array.isArray(queues)) {
      throw new TypeError("queues must be an array");
    }
    const present = new Set(queues.map((queue) => queue?.orgId));
    for (const orgId of [...this.servedCounts.keys()]) {
      if (!present.has(orgId)) this.servedCounts.delete(orgId);
    }
    const tracked = queues.map((queue) => ({
      ...queue,
      served: this.servedCounts.get(queue?.orgId) ?? 0,
    }));
    const selection = weightedFairSelect(tracked);
    if (selection) {
      this.servedCounts.set(selection.orgId, (this.servedCounts.get(selection.orgId) ?? 0) + 1);
    }
    return selection;
  }

  servedCount(orgId: string): number {
    return this.servedCounts.get(orgId) ?? 0;
  }

  reset(orgId?: string): void {
    if (orgId === undefined) this.servedCounts.clear();
    else this.servedCounts.delete(orgId);
  }
}

// --- Cost-based hierarchical rate limiting (T9.8) --------------------------

/** Upload modalities recognised by ingest analytics (`src/lib/analytics.ts`). */
export type RequestModality = "pdf" | "image" | "text";
export type LlmTier = "economy" | "standard" | "premium";

/**
 * Policy factors in cost units per page. These are relative accounting
 * weights (image OCR/vision is charged double a text-layer PDF page), NOT
 * prices: they carry no currency claim and must not be read as vendor rates.
 */
export const MODALITY_COST_FACTORS: Record<RequestModality, number> = {
  pdf: 1,
  image: 2,
  text: 0.5,
};

export const LLM_TIER_COST_FACTORS: Record<LlmTier, number> = {
  economy: 0.5,
  standard: 1,
  premium: 2,
};

export interface RequestCostInput {
  pages: number;
  modality?: RequestModality;
  llmTier?: LlmTier;
}

/** Cost units for one request: `pages x modality factor x LLM-tier factor`. */
export function computeRequestCostUnits(input: RequestCostInput): number {
  const pages = assertPositiveInteger("pages", input?.pages);
  const modality = input?.modality ?? "pdf";
  if (typeof modality !== "string" || !Object.hasOwn(MODALITY_COST_FACTORS, modality)) {
    throw new TypeError(
      `modality must be one of: ${Object.keys(MODALITY_COST_FACTORS).join(", ")}`,
    );
  }
  const llmTier = input?.llmTier ?? "standard";
  if (typeof llmTier !== "string" || !Object.hasOwn(LLM_TIER_COST_FACTORS, llmTier)) {
    throw new TypeError(`llmTier must be one of: ${Object.keys(LLM_TIER_COST_FACTORS).join(", ")}`);
  }
  return pages * MODALITY_COST_FACTORS[modality] * LLM_TIER_COST_FACTORS[llmTier];
}

export const RATE_LIMIT_SCOPES = ["global", "org", "apiKey", "ip"] as const;
export type RateLimitScope = (typeof RATE_LIMIT_SCOPES)[number];

/**
 * Limit subjects, checked in the order global -> org -> apiKey -> ip.
 * `ip` must be a hash of the client IP (never the raw address), and
 * `apiKey` a key identifier/hash (never the raw secret). `org` is the
 * server-derived org id. Omit a scope to skip it.
 */
export interface RateLimitSubjects {
  global?: string;
  org?: string;
  apiKey?: string;
  ip?: string;
}

export interface RateLimitConsumeResult {
  allowed: boolean;
  /** Configured limit for the scope, in cost units. */
  limit: number;
  /** Cost units remaining in the current window (before this request if denied). */
  remaining: number;
  /** Seconds until the current window resets. */
  resetAfterSeconds: number;
  /** Seconds the caller should wait before retrying (denials). */
  retryAfterSeconds?: number;
}

export interface CostRateLimiter {
  consume(
    scope: RateLimitScope,
    subject: string,
    costUnits: number,
  ): Promise<RateLimitConsumeResult> | RateLimitConsumeResult;
  /**
   * Optional read-only check. When present, all scopes are peeked first and
   * a denial consumes nothing from any scope; without it, scopes are
   * consumed sequentially and the first denial stops the request.
   */
  peek?(
    scope: RateLimitScope,
    subject: string,
    costUnits: number,
  ): Promise<RateLimitConsumeResult> | RateLimitConsumeResult;
}

export type CostRateLimiterFn = CostRateLimiter["consume"];

export interface RateLimitHeaders {
  "RateLimit-Limit": string;
  "RateLimit-Remaining": string;
  "RateLimit-Reset": string;
  "Retry-After"?: string;
}

export type HierarchicalRateLimitResult =
  | { allowed: true; costUnits: number; scope: RateLimitScope; headers: RateLimitHeaders }
  | {
      allowed: false;
      httpStatus: 429;
      retryAfterSeconds: number;
      reason: string;
      scope: RateLimitScope;
      costUnits: number;
      headers: Required<RateLimitHeaders>;
    };

function formatHeaderNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function toHeaders(result: RateLimitConsumeResult, retryAfterSeconds?: number): RateLimitHeaders {
  const headers: RateLimitHeaders = {
    "RateLimit-Limit": formatHeaderNumber(result.limit),
    "RateLimit-Remaining": formatHeaderNumber(result.remaining),
    "RateLimit-Reset": formatHeaderNumber(Math.ceil(Math.max(result.resetAfterSeconds, 0))),
  };
  if (retryAfterSeconds !== undefined) {
    headers["Retry-After"] = formatHeaderNumber(retryAfterSeconds);
  }
  return headers;
}

function assertConsumeResult(value: unknown, scope: RateLimitScope): RateLimitConsumeResult {
  const result = value as RateLimitConsumeResult | null;
  if (
    !result ||
    typeof result !== "object" ||
    typeof result.allowed !== "boolean" ||
    typeof result.limit !== "number" ||
    !Number.isFinite(result.limit) ||
    result.limit < 0 ||
    typeof result.remaining !== "number" ||
    !Number.isFinite(result.remaining) ||
    result.remaining < 0 ||
    typeof result.resetAfterSeconds !== "number" ||
    !Number.isFinite(result.resetAfterSeconds) ||
    result.resetAfterSeconds < 0
  ) {
    throw new TypeError(`rate limiter returned a malformed result for scope "${scope}"`);
  }
  if (
    result.retryAfterSeconds !== undefined &&
    (typeof result.retryAfterSeconds !== "number" ||
      !Number.isFinite(result.retryAfterSeconds) ||
      result.retryAfterSeconds < 0)
  ) {
    throw new TypeError(`rate limiter returned a malformed retryAfterSeconds for scope "${scope}"`);
  }
  return result;
}

function denial(
  scope: RateLimitScope,
  costUnits: number,
  result: RateLimitConsumeResult,
): HierarchicalRateLimitResult {
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil(result.retryAfterSeconds ?? result.resetAfterSeconds),
  );
  return {
    allowed: false,
    httpStatus: 429,
    retryAfterSeconds,
    reason: "RATE_LIMIT_EXCEEDED",
    scope,
    costUnits,
    headers: toHeaders(result, retryAfterSeconds) as Required<RateLimitHeaders>,
  };
}

function allowResult(
  costUnits: number,
  consumed: { scope: RateLimitScope; result: RateLimitConsumeResult }[],
): HierarchicalRateLimitResult {
  // Report the tightest scope (lowest remaining fraction, then lowest remaining).
  let tightest = consumed[0] as { scope: RateLimitScope; result: RateLimitConsumeResult };
  for (const entry of consumed.slice(1)) {
    const entryRatio = entry.result.limit > 0 ? entry.result.remaining / entry.result.limit : 0;
    const tightestRatio =
      tightest.result.limit > 0 ? tightest.result.remaining / tightest.result.limit : 0;
    if (
      entryRatio < tightestRatio ||
      (entryRatio === tightestRatio && entry.result.remaining < tightest.result.remaining)
    ) {
      tightest = entry;
    }
  }
  return {
    allowed: true,
    costUnits,
    scope: tightest.scope,
    headers: toHeaders(tightest.result),
  };
}

/**
 * Check (and, when allowed, charge) the hierarchical cost-based limit in
 * global -> org -> apiKey -> ip order. The first denying scope short-circuits
 * with a 429 result carrying `Retry-After` and IETF `RateLimit-*` metadata
 * for that scope. With a peek-capable limiter a denial charges no scope.
 * (Scopes are consumed in order; a specialised limiter needing atomic
 * multi-scope charging must make `consume` transactional itself.)
 */
export async function evaluateHierarchicalRateLimit(
  subjects: RateLimitSubjects,
  costUnits: number,
  limiter: CostRateLimiter | CostRateLimiterFn,
): Promise<HierarchicalRateLimitResult> {
  if (typeof costUnits !== "number" || !Number.isFinite(costUnits) || costUnits <= 0) {
    throw new TypeError("costUnits must be a finite number > 0");
  }
  const entries: { scope: RateLimitScope; subject: string }[] = [];
  for (const scope of RATE_LIMIT_SCOPES) {
    const subject = subjects?.[scope];
    if (subject === undefined) continue;
    if (
      typeof subject !== "string" ||
      subject.length === 0 ||
      subject !== subject.trim() ||
      /[\s\u0000-\u001F\u007F]/u.test(subject)
    ) {
      throw new TypeError(
        `subjects.${scope} must be a non-empty identifier (hashed for ip/apiKey) with no whitespace/control characters`,
      );
    }
    entries.push({ scope, subject });
  }
  if (entries.length === 0) {
    throw new TypeError("at least one rate-limit subject (global/org/apiKey/ip) is required");
  }

  const limiterObject = (typeof limiter === "function" ? null : limiter) as CostRateLimiter | null;
  if (
    typeof limiter !== "function" &&
    (limiterObject === null ||
      typeof limiterObject !== "object" ||
      typeof limiterObject.consume !== "function")
  ) {
    throw new TypeError("limiter must be a function or an object with a consume method");
  }
  const consume: CostRateLimiterFn =
    typeof limiter === "function"
      ? limiter
      : (limiterObject as CostRateLimiter).consume.bind(limiterObject as CostRateLimiter);
  const peek: CostRateLimiterFn | undefined =
    limiterObject !== null && typeof limiterObject.peek === "function"
      ? (limiterObject.peek.bind(limiterObject) as CostRateLimiterFn)
      : undefined;

  if (peek) {
    for (const { scope, subject } of entries) {
      const checked = assertConsumeResult(await peek(scope, subject, costUnits), scope);
      if (!checked.allowed) return denial(scope, costUnits, checked);
    }
  }

  const consumed: { scope: RateLimitScope; result: RateLimitConsumeResult }[] = [];
  for (const { scope, subject } of entries) {
    const result = assertConsumeResult(await consume(scope, subject, costUnits), scope);
    if (!result.allowed) return denial(scope, costUnits, result);
    consumed.push({ scope, result });
  }
  return allowResult(costUnits, consumed);
}

// --- Bounded in-memory limiter (dev/single-process fallback) ---------------

export interface InMemoryCostRateLimiterOptions {
  /** Cost-unit limit per scope per window. A scope used must be configured. */
  limits: Partial<Record<RateLimitScope, number>>;
  windowMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface WindowEntry {
  used: number;
  expiresAt: number;
}

/**
 * Fixed-window in-memory cost limiter implementing {@link CostRateLimiter}
 * (with `peek`, so hierarchical denials charge no scope). Bounds memory via
 * `maxEntries` LRU eviction. Production must use a shared Redis/Valkey
 * limiter behind the same interface; this fallback is per-process only.
 */
export class InMemoryCostRateLimiter implements CostRateLimiter {
  private readonly limits: Partial<Record<RateLimitScope, number>>;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, WindowEntry>();

  constructor(options: InMemoryCostRateLimiterOptions) {
    if (!options || typeof options !== "object" || !options.limits) {
      throw new TypeError("InMemoryCostRateLimiter requires a limits option");
    }
    for (const [scope, limit] of Object.entries(options.limits)) {
      if (!(RATE_LIMIT_SCOPES as readonly string[]).includes(scope)) {
        throw new TypeError(`unknown rate-limit scope "${scope}"`);
      }
      if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
        throw new TypeError(`limits.${scope} must be a finite number > 0`);
      }
    }
    const windowMs = options.windowMs ?? 60_000;
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
      throw new TypeError("windowMs must be a finite number > 0");
    }
    const maxEntries = options.maxEntries ?? 10_000;
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError("maxEntries must be a positive integer");
    }
    this.limits = { ...options.limits };
    this.windowMs = windowMs;
    this.maxEntries = maxEntries;
    this.now = options.now ?? Date.now;
  }

  peek(scope: RateLimitScope, subject: string, costUnits: number): RateLimitConsumeResult {
    return this.evaluate(scope, subject, costUnits, false);
  }

  consume(scope: RateLimitScope, subject: string, costUnits: number): RateLimitConsumeResult {
    return this.evaluate(scope, subject, costUnits, true);
  }

  reset(): void {
    this.entries.clear();
  }

  private evaluate(
    scope: RateLimitScope,
    subject: string,
    costUnits: number,
    charge: boolean,
  ): RateLimitConsumeResult {
    if (!(RATE_LIMIT_SCOPES as readonly string[]).includes(scope)) {
      throw new TypeError(`unknown rate-limit scope "${scope}"`);
    }
    if (
      typeof subject !== "string" ||
      subject.length === 0 ||
      /[\s\u0000-\u001F\u007F]/u.test(subject)
    ) {
      throw new TypeError(
        "subject must be a non-empty identifier with no whitespace/control characters",
      );
    }
    if (typeof costUnits !== "number" || !Number.isFinite(costUnits) || costUnits <= 0) {
      throw new TypeError("costUnits must be a finite number > 0");
    }
    const limit = this.limits[scope];
    if (limit === undefined) {
      throw new TypeError(`no limit configured for scope "${scope}"`);
    }
    const now = this.now();
    const key = `${scope}\u0000${subject}`;
    let entry = this.entries.get(key);
    if (entry && now >= entry.expiresAt) {
      this.entries.delete(key);
      entry = undefined;
    }
    const used = entry?.used ?? 0;
    const resetAfterSeconds = entry
      ? Math.max(0, (entry.expiresAt - now) / 1000)
      : this.windowMs / 1000;
    if (used + costUnits > limit) {
      return {
        allowed: false,
        limit,
        remaining: Math.max(limit - used, 0),
        resetAfterSeconds,
        retryAfterSeconds: Math.max(1, Math.ceil(resetAfterSeconds)),
      };
    }
    if (charge) {
      if (entry) {
        // Refresh LRU position.
        this.entries.delete(key);
        entry.used += costUnits;
        this.entries.set(key, entry);
      } else {
        while (this.entries.size >= this.maxEntries) {
          const oldest = this.entries.keys().next().value;
          if (oldest === undefined) break;
          this.entries.delete(oldest);
        }
        entry = { used: costUnits, expiresAt: now + this.windowMs };
        this.entries.set(key, entry);
      }
    }
    return {
      allowed: true,
      limit,
      remaining: Math.max(limit - (used + costUnits), 0),
      resetAfterSeconds,
    };
  }
}
