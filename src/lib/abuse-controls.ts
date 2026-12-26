// T2.18 - abuse controls for the free tier.
//
// Pure policy helpers for the signup/ingest abuse gates: disposable-email
// screening, fail-closed free-tier email eligibility, hashed-signal velocity
// limits, and Cloudflare Turnstile verification. Callers wire these into the
// signup and ingest routes (see docs/security/ABUSE_CONTROLS.md); nothing here
// logs raw emails, IPs, device ids, tokens, or secrets, velocity keys are
// built only from HMAC hashes (see hashClientSignal), and every gate fails
// closed when its inputs are missing or malformed.
import { createHmac } from "node:crypto";

import disposableEmailDomains from "../data/disposable-email-domains.json" with { type: "json" };
import { serverEnv } from "./env.ts";

// ---------------------------------------------------------------------------
// Email domain handling
// ---------------------------------------------------------------------------

const DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Lowercase, trimmed, syntactically valid domain, or null. */
function normalizeDomain(domain: string): string | null {
  const cleaned = domain.trim().toLowerCase().replace(/\.$/, "");
  if (cleaned.length === 0 || cleaned.length > 253) return null;
  if (!DOMAIN_PATTERN.test(cleaned)) return null;
  return cleaned;
}

/**
 * Extract the domain from an email address: lowercase and trimmed, with a
 * trailing dot stripped. Returns null for anything that is not a plausible
 * address with a dotted domain.
 */
export function normalizeEmailDomain(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > 254) return null;
  if (/\s/.test(trimmed)) return null;
  const parts = trimmed.split("@");
  if (parts.length !== 2) return null;
  const [local, rawDomain] = parts;
  if (local.length === 0 || local.length > 64) return null;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
  return normalizeDomain(rawDomain);
}

const disposableSet: ReadonlySet<string> = new Set(
  (disposableEmailDomains as string[])
    .map((domain) => normalizeDomain(domain))
    .filter((domain): domain is string => domain !== null),
);

/** The vendored disposable-domain blocklist, sorted. See ABUSE_CONTROLS.md. */
export const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [...disposableSet].sort();

function isDisposableDomain(domain: string): boolean {
  const labels = domain.split(".");
  for (let i = 0; i < labels.length; i += 1) {
    if (disposableSet.has(labels.slice(i).join("."))) return true;
  }
  return false;
}

/**
 * True when the address domain is, or is a subdomain of, a known disposable
 * domain (sub@mailinator.com is blocked by the mailinator.com entry).
 * Malformed addresses are not disposable; the free-tier gate rejects them
 * separately.
 */
export function isDisposableEmail(email: unknown): boolean {
  const domain = normalizeEmailDomain(email);
  return domain !== null && isDisposableDomain(domain);
}

export type FreeTierEmailCode = "EMAIL_REQUIRED" | "EMAIL_UNVERIFIED" | "DISPOSABLE_EMAIL";

export interface FreeTierEmailInput {
  email?: string | null;
  emailVerified?: boolean | null;
}

export interface FreeTierEmailResult {
  allowed: boolean;
  code?: FreeTierEmailCode;
  message?: string;
}

/**
 * Free-tier email eligibility. Fails closed: a missing or malformed address
 * is EMAIL_REQUIRED, anything other than emailVerified === true is
 * EMAIL_UNVERIFIED, and a verified disposable address is DISPOSABLE_EMAIL.
 * Messages never echo the address.
 */
export function evaluateEmailForFreeTier(input: FreeTierEmailInput): FreeTierEmailResult {
  const domain = normalizeEmailDomain(input?.email ?? null);
  if (domain === null) {
    return {
      allowed: false,
      code: "EMAIL_REQUIRED",
      message: "A valid email address is required for the free tier.",
    };
  }
  if (input?.emailVerified !== true) {
    return {
      allowed: false,
      code: "EMAIL_UNVERIFIED",
      message: "Verify your email address before using the free tier.",
    };
  }
  if (isDisposableDomain(domain)) {
    return {
      allowed: false,
      code: "DISPOSABLE_EMAIL",
      message:
        "Disposable email addresses are not eligible for the free tier. Use a permanent email address.",
    };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Client-signal hashing
// ---------------------------------------------------------------------------

function resolveHashSecret(secret: string | undefined): string {
  if (typeof secret === "string" && secret.trim() !== "") return secret;
  try {
    return serverEnv.AUDIT_HASH_SECRET ?? "";
  } catch {
    return "";
  }
}

/**
 * HMAC-SHA256 of a client signal (IP or device id) under a secret. Callers
 * pass the hex digest - never the raw signal - into velocity limits, audit
 * records, or logs. Throws (without echoing the value) on an empty value or
 * a missing secret, so a raw signal can never slip through unhashed.
 */
export function hashClientSignal(value: string, secret?: string): string {
  const signal = typeof value === "string" ? value.trim() : "";
  const key = resolveHashSecret(secret);
  if (signal === "" || key === "") {
    throw new Error("hashClientSignal requires a non-empty value and a non-empty secret");
  }
  return createHmac("sha256", key).update(signal).digest("hex");
}

// ---------------------------------------------------------------------------
// Velocity limits (hashed signals only)
// ---------------------------------------------------------------------------

export interface VelocityStore {
  getCount(key: string, windowMs: number): number;
  increment(key: string, windowMs: number): number;
}

export interface InMemoryVelocityStoreOptions {
  /** Hard cap on tracked keys; oldest entries are evicted beyond it. */
  maxEntries?: number;
  now?: () => number;
}

interface VelocityEntry {
  count: number;
  windowStart: number;
  windowMs: number;
}

function assertStoreArgs(key: string, windowMs: number): void {
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error("velocity key must be a non-empty string");
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error("velocity windowMs must be a positive number");
  }
}

/**
 * Bounded in-process velocity store. Counts live in fixed windows anchored
 * at the first hit for a key; a call with a different windowMs than the
 * entry's resets it. Recency is LRU: get/increment refresh an entry, and
 * inserting past maxEntries evicts the least recently used key, so the map
 * cannot grow without bound. Keys must already be hashes/digests - this
 * store never sees raw signals from evaluateVelocityLimit callers.
 */
export class InMemoryVelocityStore implements VelocityStore {
  readonly #entries = new Map<string, VelocityEntry>();
  readonly #maxEntries: number;
  readonly #now: () => number;

  constructor(options: InMemoryVelocityStoreOptions = {}) {
    const maxEntries = options.maxEntries ?? 10_000;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error("maxEntries must be a positive integer");
    }
    this.#maxEntries = maxEntries;
    this.#now = options.now ?? Date.now;
  }

  get size(): number {
    return this.#entries.size;
  }

  clear(): void {
    this.#entries.clear();
  }

  getCount(key: string, windowMs: number): number {
    assertStoreArgs(key, windowMs);
    const entry = this.#entries.get(key);
    if (!entry) return 0;
    if (this.#expired(entry, windowMs)) {
      entry.count = 0;
      entry.windowStart = this.#now();
      entry.windowMs = windowMs;
      this.#touch(key, entry);
      return 0;
    }
    this.#touch(key, entry);
    return entry.count;
  }

  increment(key: string, windowMs: number): number {
    assertStoreArgs(key, windowMs);
    const existing = this.#entries.get(key);
    let entry: VelocityEntry;
    if (!existing || this.#expired(existing, windowMs)) {
      entry = { count: 1, windowStart: this.#now(), windowMs };
    } else {
      existing.count += 1;
      entry = existing;
    }
    this.#touch(key, entry);
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      this.#entries.delete(oldest);
    }
    return entry.count;
  }

  #expired(entry: VelocityEntry, windowMs: number): boolean {
    const now = this.#now();
    return (
      entry.windowMs !== windowMs || now < entry.windowStart || now - entry.windowStart >= windowMs
    );
  }

  #touch(key: string, entry: VelocityEntry): void {
    this.#entries.delete(key);
    this.#entries.set(key, entry);
  }
}

export const VELOCITY_WINDOWS = {
  signupIpMs: 60 * 60 * 1000,
  deviceMs: 24 * 60 * 60 * 1000,
  ingestIpMs: 60 * 60 * 1000,
} as const;

export interface VelocityPolicy {
  signupPerIpPerHour?: number;
  accountsPerDevicePerDay?: number;
  ingestPerIpPerHour?: number;
}

/** Proposed starting limits (see ABUSE_CONTROLS.md); callers may override. */
export const DEFAULT_VELOCITY_POLICY: Required<VelocityPolicy> = {
  signupPerIpPerHour: 5,
  accountsPerDevicePerDay: 3,
  ingestPerIpPerHour: 10,
};

export type VelocityAction = "signup" | "ingest";

export interface VelocityLimitInput {
  kind?: VelocityAction | string;
  action?: VelocityAction | string;
  /** HMAC digest of the client IP (see hashClientSignal); never a raw IP. */
  ipHash?: string | null;
  /** HMAC digest of the device token/id; never a raw device id. */
  deviceHash?: string | null;
  deviceTokenHash?: string | null;
}

export type VelocityResult =
  | { allowed: true; remaining: number }
  | {
      allowed: false;
      code: "RATE_LIMITED" | "MISSING_SIGNAL";
      message: string;
      remaining: 0;
      retryAfterMs?: number;
    };

function resolveLimit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value >= 1 ? value : fallback;
}

function cleanHash(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 512 || /\s/.test(trimmed)) return null;
  return trimmed;
}

function missingSignalResult(): VelocityResult {
  return {
    allowed: false,
    code: "MISSING_SIGNAL",
    message: "A hashed client signal is required for this action.",
    remaining: 0,
  };
}

/**
 * Check (and, when allowed, consume) velocity budget for a signup or ingest
 * attempt. All applicable rules are checked before any counter is
 * incremented, so a denied attempt consumes nothing. Signup applies the
 * per-IP hourly limit and, when a device hash is present, the per-device
 * daily limit; ingest applies only the per-IP hourly limit. Missing hashed
 * signals fail closed instead of skipping the gate.
 */
export function evaluateVelocityLimit(
  input: VelocityLimitInput,
  store: VelocityStore,
  policy: VelocityPolicy = {},
): VelocityResult {
  if (!store || typeof store.getCount !== "function" || typeof store.increment !== "function") {
    throw new Error("evaluateVelocityLimit requires a velocity store");
  }
  const action: VelocityAction =
    (input?.action ?? input?.kind)?.toString().trim().toLowerCase() === "ingest"
      ? "ingest"
      : "signup";
  const ipHash = cleanHash(input?.ipHash);
  const deviceHash = cleanHash(input?.deviceTokenHash ?? input?.deviceHash);

  interface Rule {
    key: string;
    windowMs: number;
    limit: number;
  }
  const rules: Rule[] = [];
  if (action === "ingest") {
    if (!ipHash) return missingSignalResult();
    rules.push({
      key: `ingest:ip:${ipHash}`,
      windowMs: VELOCITY_WINDOWS.ingestIpMs,
      limit: resolveLimit(policy.ingestPerIpPerHour, DEFAULT_VELOCITY_POLICY.ingestPerIpPerHour),
    });
  } else {
    if (!ipHash && !deviceHash) return missingSignalResult();
    if (ipHash) {
      rules.push({
        key: `signup:ip:${ipHash}`,
        windowMs: VELOCITY_WINDOWS.signupIpMs,
        limit: resolveLimit(policy.signupPerIpPerHour, DEFAULT_VELOCITY_POLICY.signupPerIpPerHour),
      });
    }
    if (deviceHash) {
      rules.push({
        key: `signup:device:${deviceHash}`,
        windowMs: VELOCITY_WINDOWS.deviceMs,
        limit: resolveLimit(
          policy.accountsPerDevicePerDay,
          DEFAULT_VELOCITY_POLICY.accountsPerDevicePerDay,
        ),
      });
    }
  }

  for (const rule of rules) {
    if (store.getCount(rule.key, rule.windowMs) >= rule.limit) {
      return {
        allowed: false,
        code: "RATE_LIMITED",
        message: "Too many attempts. Try again later.",
        remaining: 0,
        // Upper bound only: the store interface does not expose window start.
        retryAfterMs: rule.windowMs,
      };
    }
  }

  let remaining = Number.POSITIVE_INFINITY;
  for (const rule of rules) {
    const count = store.increment(rule.key, rule.windowMs);
    remaining = Math.min(remaining, rule.limit - count);
  }
  return { allowed: true, remaining: Math.max(0, remaining) };
}

// ---------------------------------------------------------------------------
// Cloudflare Turnstile verification
// ---------------------------------------------------------------------------

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const TURNSTILE_TIMEOUT_MS = 5_000;

export type TurnstileFailureReason =
  | "missing_token"
  | "missing_secret"
  | "http_error"
  | "timeout"
  | "network_error"
  | "verification_failed";

export type TurnstileResult =
  | { ok: true }
  | { ok: true; skipped: true; reason: "not_configured" }
  | { ok: false; reason: TurnstileFailureReason };

export interface VerifyTurnstileInput {
  token?: string | null;
  /** HMAC digest of the client IP, sent as the siteverify remoteip field. */
  remoteIpHash?: string | null;
  /** Overrides the configured secret; an empty string means unconfigured. */
  secret?: string | null;
  fetchImpl?: typeof fetch;
  /** Require a configured secret even outside production. */
  requireInProd?: boolean;
  /** Test seam for the environment name; defaults to the server environment. */
  nodeEnv?: string | null;
  timeoutMs?: number;
}

function resolveTurnstileSecret(explicit: string | null | undefined): string | undefined {
  if (typeof explicit === "string") return explicit.trim() || undefined;
  try {
    const configured = serverEnv.TURNSTILE_SECRET_KEY;
    return typeof configured === "string" && configured.trim() !== ""
      ? configured.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

function resolveNodeEnv(explicit: string | null | undefined): string | undefined {
  if (typeof explicit === "string" && explicit.trim() !== "") return explicit.trim().toLowerCase();
  try {
    return serverEnv.NODE_ENV;
  } catch {
    return undefined;
  }
}

/**
 * Verify a Turnstile token against Cloudflare's siteverify endpoint. Fails
 * closed on a missing token, HTTP error, timeout, network error, or any
 * response whose success field is not exactly true. When no secret is
 * configured the check is skipped in non-production ({ skipped: true }) and
 * refused in production or when requireInProd is set. Results contain only
 * ok/reason - never the token, secret, or upstream payload.
 */
export async function verifyTurnstileToken(
  input: VerifyTurnstileInput = {},
): Promise<TurnstileResult> {
  const secret = resolveTurnstileSecret(input?.secret);
  if (!secret) {
    const required =
      input?.requireInProd === true || resolveNodeEnv(input?.nodeEnv) === "production";
    return required
      ? { ok: false, reason: "missing_secret" }
      : { ok: true, skipped: true, reason: "not_configured" };
  }

  const token = typeof input?.token === "string" ? input.token.trim() : "";
  if (token === "") return { ok: false, reason: "missing_token" };

  const fetchImpl = input?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return { ok: false, reason: "network_error" };

  const timeoutMs =
    input?.timeoutMs !== undefined &&
    Number.isFinite(input.timeoutMs) &&
    input.timeoutMs >= 1 &&
    input.timeoutMs <= 30_000
      ? Math.floor(input.timeoutMs)
      : TURNSTILE_TIMEOUT_MS;

  const body = new URLSearchParams({ secret, response: token });
  const remoteIpHash = cleanHash(input?.remoteIpHash);
  if (remoteIpHash) body.set("remoteip", remoteIpHash);

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("turnstile verification timed out"));
    }, timeoutMs);
  });

  let fetchPromise: Promise<Response>;
  try {
    fetchPromise = Promise.resolve(
      fetchImpl(TURNSTILE_VERIFY_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: controller.signal,
      }),
    );
  } catch {
    if (timer) clearTimeout(timer);
    return { ok: false, reason: "network_error" };
  }
  // A fetch that settles after the timeout wins the race must not surface as
  // an unhandled rejection.
  void fetchPromise.catch(() => undefined);

  try {
    const response = await Promise.race([fetchPromise, timeoutPromise]);
    const httpOk =
      typeof response?.ok === "boolean"
        ? response.ok
        : response?.status >= 200 && response?.status < 300;
    if (!response || !httpOk) return { ok: false, reason: "http_error" };

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, reason: "verification_failed" };
    }
    if (
      payload !== null &&
      typeof payload === "object" &&
      (payload as { success?: unknown }).success === true
    ) {
      return { ok: true };
    }
    return { ok: false, reason: "verification_failed" };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (timedOut || name === "AbortError" || name === "TimeoutError") {
      return { ok: false, reason: "timeout" };
    }
    return { ok: false, reason: "network_error" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
