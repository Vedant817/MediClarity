// Automated key-based pre-egress firewall for external API calls and logs.
//
// Enforces two rules mechanically so callers never have to "remember" to be safe:
// 1. Secret blocking: throws SecretEgressBlockedError (static rule id only —
//    never echoes the secret) if outbound text contains API keys, DB URIs with
//    embedded credentials, PEM private keys, or JWTs.
// 2. Reversible PII scrubbing: replaces Aadhaar (Verhoeff-validated), PAN,
//    ABHA IDs, emails, Indian/E.164 phones, DOBs, and caller-supplied names with
//    ephemeral per-call placeholders (`[PII_EMAIL_1]`, ...). The mapping stays
//    strictly in memory for the single call and is never persisted or logged.
import { createHmac } from "node:crypto";

export type SecretRuleId =
  | "stripe_or_openai_secret"
  | "clerk_live_publishable"
  | "resend_api_key"
  | "groq_api_key"
  | "google_api_key"
  | "aws_access_key_id"
  | "mongo_uri_credentials"
  | "pem_private_key"
  | "jwt_token";

export class SecretEgressBlockedError extends Error {
  readonly code = "SECRET_EGRESS_BLOCKED" as const;
  readonly ruleId: SecretRuleId;

  constructor(ruleId: SecretRuleId) {
    super(`Outbound payload blocked by egress guard (matched rule: ${ruleId})`);
    this.name = "SecretEgressBlockedError";
    this.ruleId = ruleId;
  }
}

const SECRET_RULES: ReadonlyArray<{ id: SecretRuleId; pattern: RegExp }> = [
  { id: "pem_private_key", pattern: /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/ },
  {
    id: "mongo_uri_credentials",
    pattern: /mongodb(?:\+srv)?:\/\/[^/\s:@]{1,128}:[^/\s@]{1,256}@/,
  },
  { id: "aws_access_key_id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "groq_api_key", pattern: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { id: "resend_api_key", pattern: /\bre_[A-Za-z0-9_]{20,}\b/ },
  { id: "clerk_live_publishable", pattern: /\bpk_live_[A-Za-z0-9_-]{16,}\b/ },
  { id: "stripe_or_openai_secret", pattern: /\bsk(?:_live_|_test_|-)[A-Za-z0-9_-]{20,}\b/ },
  { id: "google_api_key", pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { id: "jwt_token", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

/** Throw SecretEgressBlockedError if `text` appears to contain raw credentials. */
export function assertNoSecretsInEgress(text: string): void {
  if (!text) return;
  for (const rule of SECRET_RULES) {
    if (rule.pattern.test(text)) {
      throw new SecretEgressBlockedError(rule.id);
    }
  }
}

// Verhoeff checksum tables for Indian Aadhaar validation (avoids false positives on 12-digit lab IDs).
const VERHOEFF_D: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];

const VERHOEFF_P: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function isValidAadhaarNumber(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 12) return false;
  if (digits[0] === "0" || digits[0] === "1") return false;
  let c = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const digit = digits.charCodeAt(digits.length - 1 - i) - 48;
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][digit]];
  }
  return c === 0;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ABHA_RE = /(?<!\d)\d{2}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}(?!\d)/g;
const AADHAAR_RE = /(?<!\d)\d{4}[- ]?\d{4}[- ]?\d{4}(?!\d)/g;
const PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
const DOB_ISO_RE = /(?<!\d)(?:19|20)\d{2}-\d{2}-\d{2}(?!\d)/g;
const DOB_LOCAL_RE = /(?<!\d)\d{1,2}[/-]\d{1,2}[/-](?:19|20)\d{2}(?!\d)/g;
const PHONE_IN_RE = /(?<!\d)(?:\+?91[\s-]?)?0?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;
const PHONE_LANDLINE_RE = /(?<!\d)0\d{2,4}[\s-]?\d{6,8}(?!\d)/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface EgressScrubOptions {
  /** Known patient/clinician names to replace with opaque placeholders. */
  names?: readonly string[];
  /** When false, skip the secret blocker (never recommended for outbound APIs). */
  blockSecrets?: boolean;
  /** When true (default), redact dates matching ISO/local DOB shapes. */
  redactDates?: boolean;
}

export interface EgressScrubResult {
  readonly sanitizedText: string;
  readonly replacementsCount: number;
  readonly countsByKind: Readonly<Record<string, number>>;
  readonly tokenMapSize: number;
  /** Restore ephemeral placeholders strictly in memory for the current response. */
  restore(responseText: string): string;
}

export interface EgressScrubSession {
  readonly valueToToken: Map<string, string>;
  readonly tokenToValue: Map<string, string>;
  readonly countsByKind: Record<string, number>;
  readonly nextTokenIndexByKind: Record<string, number>;
}

export function createEgressScrubSession(): EgressScrubSession {
  return {
    valueToToken: new Map(),
    tokenToValue: new Map(),
    countsByKind: {},
    nextTokenIndexByKind: {},
  };
}

export function restoreFromEgressSession(
  responseText: string,
  session: EgressScrubSession,
): string {
  let restored = responseText;
  for (const [token, original] of session.tokenToValue.entries()) {
    restored = restored.replaceAll(token, original);
  }
  return restored;
}

/**
 * Scrub PII and block secret leakage before sending text to an external
 * non-PHI / dev API. Pass a shared `session` across multiple messages in one
 * request so placeholder IDs (`[PII_EMAIL_1]`, `[PII_EMAIL_2]`) never collide.
 */
export function scrubForExternalApi(
  text: string,
  options: EgressScrubOptions = {},
  session: EgressScrubSession = createEgressScrubSession(),
): EgressScrubResult {
  const input = typeof text === "string" ? text : "";
  if (options.blockSecrets !== false) {
    assertNoSecretsInEgress(input);
  }

  let replacementsCount = 0;

  const replaceWithToken = (kind: string, match: string): string => {
    const cacheKey = `${kind}:${match.toLowerCase()}`;
    const existing = session.valueToToken.get(cacheKey);
    if (existing) {
      replacementsCount += 1;
      session.countsByKind[kind] = (session.countsByKind[kind] ?? 0) + 1;
      return existing;
    }
    const nextIdx = (session.nextTokenIndexByKind[kind] ?? 0) + 1;
    session.nextTokenIndexByKind[kind] = nextIdx;
    const token = `[PII_${kind}_${nextIdx}]`;
    session.valueToToken.set(cacheKey, token);
    session.tokenToValue.set(token, match);
    replacementsCount += 1;
    session.countsByKind[kind] = (session.countsByKind[kind] ?? 0) + 1;
    return token;
  };

  let out = input
    .replace(EMAIL_RE, (m) => replaceWithToken("EMAIL", m))
    .replace(ABHA_RE, (m) => replaceWithToken("ABHA", m))
    .replace(AADHAAR_RE, (m) => (isValidAadhaarNumber(m) ? replaceWithToken("AADHAAR", m) : m))
    .replace(PAN_RE, (m) => replaceWithToken("PAN", m));

  if (options.redactDates !== false) {
    out = out
      .replace(DOB_ISO_RE, (m) => replaceWithToken("DATE", m))
      .replace(DOB_LOCAL_RE, (m) => replaceWithToken("DATE", m));
  }

  out = out
    .replace(PHONE_IN_RE, (m) => replaceWithToken("PHONE", m))
    .replace(PHONE_LANDLINE_RE, (m) => replaceWithToken("PHONE", m));

  if (options.names?.length) {
    const parts = new Set<string>();
    for (const name of options.names) {
      const trimmed = name.trim();
      if (trimmed.length < 3) continue;
      parts.add(trimmed);
      for (const word of trimmed.split(/\s+/)) {
        if (word.length >= 3) parts.add(word);
      }
    }
    // Replace longest tokens first so full names match before individual words.
    const sorted = [...parts].sort((a, b) => b.length - a.length);
    for (const part of sorted) {
      const re = new RegExp(`(?<![A-Za-z])${escapeRegExp(part)}(?![A-Za-z])`, "gi");
      out = out.replace(re, (m) => replaceWithToken("NAME", m));
    }
  }

  return {
    sanitizedText: out,
    replacementsCount,
    countsByKind: Object.freeze({ ...session.countsByKind }),
    tokenMapSize: session.tokenToValue.size,
    restore(responseText: string): string {
      let restored = responseText;
      for (const [token, original] of session.tokenToValue.entries()) {
        restored = restored.replaceAll(token, original);
      }
      return restored;
    },
  };
}

/**
 * Deterministic keyed HMAC-SHA256 digest for logs/telemetry correlation.
 * Requires a non-empty secret key; never falls back to a static key.
 */
export function keyedEgressDigest(value: string, secretKey: string, purpose = "egress"): string {
  if (!secretKey || secretKey.length < 16) {
    throw new Error("keyedEgressDigest requires a secret key of at least 16 characters");
  }
  const digest = createHmac("sha256", secretKey)
    .update(`${purpose}\0${value}`)
    .digest("hex")
    .slice(0, 24);
  return `hmac:${purpose}:${digest}`;
}
