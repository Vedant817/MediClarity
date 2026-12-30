// P5 T5.1 — PHI redaction for telemetry.
//
// Nothing that leaves the process for logs, traces or error reporting may carry
// patient data. This module is the single gate: it walks a structured payload
// and, by key:
//   - passes allowlisted operational keys unchanged (model, route, status...);
//   - replaces the value of PHI-class keys with `[REDACTED:<len>]`;
//   - pseudonymizes identifier keys with HMAC-SHA256 (`hmac:<hex>`) when a
//     secret is configured, and redacts them fully when it is not;
//   - scrubs free text for Indian phone numbers, emails, ABHA (14 digits),
//     Aadhaar-like numbers (12 digits), dates of birth and known names.
//
// The default secret is TELEMETRY_HASH_SECRET. Without it the library still
// redacts (it never falls back to a fixed key), it simply cannot preserve
// correlation between events.
import { createHmac } from "node:crypto";

import { serverEnv } from "./env.ts";

export type RedactOptions = {
  /** Names to scrub (the tenant profile's name, a clinician's name...). */
  names?: string[];
  /** HMAC key for identifier pseudonymization. Defaults to the environment. */
  secret?: string;
  /** Depth at which nested objects are cut off. */
  maxDepth?: number;
};

const MAX_DEPTH_DEFAULT = 8;

/** Operational keys whose values are safe to keep verbatim. */
const ALLOWED_KEYS = new Set([
  "model",
  "provider",
  "route",
  "path",
  "method",
  "status",
  "statuscode",
  "level",
  "event",
  "service",
  "component",
  "env",
  "environment",
  "version",
  "appversion",
  "duration",
  "durationms",
  "latency",
  "latencyms",
  "tokensin",
  "tokensout",
  "tokencount",
  "count",
  "total",
  "ok",
  "success",
  "retry",
  "attempt",
  "attempts",
  "flag",
  "category",
  "action",
  "resourcetype",
  "traceid",
  "spanid",
  "requestid",
  "correlationid",
  "timestamp",
  "ts",
  "createdat",
  "updatedat",
  "startedat",
  "finishedat",
  "unit",
  "ucumunit",
  "loinc",
  "loincmapping",
  "localcode",
  "referenceRangeSource",
  "httpmethod",
  "httpstatus",
  "useragentfamily",
]);

/** Keys whose string values never leave the process in any form. */
const PHI_KEYS = new Set([
  "text",
  "ocr",
  "rawtext",
  "content",
  "summary",
  "prompt",
  "completion",
  "response",
  "answer",
  "question",
  "query",
  "transcript",
  "symptoms",
  "diagnosis",
  "patientname",
  "name",
  "firstname",
  "lastname",
  "fullname",
  "email",
  "phone",
  "phonenumber",
  "mobile",
  "address",
  "abha",
  "abhanumber",
  "aadhaar",
  "aadhaarnumber",
  "dob",
  "dateofbirth",
  "birthdate",
  "fileurl",
  "documenturl",
  "audio",
  "filedata",
  "original",
]);

/** Keys that are identifiers: pseudonymized, never printed raw. */
function isIdKey(key: string): boolean {
  return /(?:^|[_-])id$/i.test(key) || /Id$/.test(key);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// 14 digits, optionally grouped (ABHA health id).
const ABHA = /(?<!\d)\d{2}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}(?!\d)/g;
// 12 digits, optionally grouped (Aadhaar-shaped).
const AADHAAR = /(?<!\d)\d{4}[- ]?\d{4}[- ]?\d{4}(?!\d)/g;
const DOB_ISO = /(?<!\d)(?:19|20)\d{2}-\d{2}-\d{2}(?!\d)/g;
const DOB_LOCAL = /(?<!\d)\d{1,2}[/-]\d{1,2}[/-](?:19|20)\d{2}(?!\d)/g;
// Indian mobile numbers: optional +91 / 0 prefix, optional separator.
const PHONE_IN = /(?<!\d)(?:\+?91[\s-]?)?0?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;
// Landline with STD code, e.g. 011-2345-6789.
const PHONE_LANDLINE = /(?<!\d)0\d{2,4}[\s-]?\d{6,8}(?!\d)/g;

const PLACEHOLDER = {
  email: "[REDACTED:EMAIL]",
  abha: "[REDACTED:ABHA]",
  aadhaar: "[REDACTED:AADHAAR]",
  dob: "[REDACTED:DOB]",
  phone: "[REDACTED:PHONE]",
  name: "[REDACTED:NAME]",
};

/** Regex-scrub free text. Names are scrubbed too when provided. */
export function scrubPii(text: string, names: string[] = []): string {
  // Every pattern below needs a digit (phone, ABHA, Aadhaar, DOB) or an "@"
  // (email); the only letter-only pattern is the provided names list. So a
  // string with neither, and no names to look for, cannot match anything -
  // the common case for operational strings, and the scans are not free.
  if (names.length === 0 && !/[0-9@]/.test(text)) return text;
  let out = text
    .replace(EMAIL, PLACEHOLDER.email)
    .replace(ABHA, PLACEHOLDER.abha)
    .replace(AADHAAR, PLACEHOLDER.aadhaar)
    .replace(DOB_ISO, PLACEHOLDER.dob)
    .replace(DOB_LOCAL, PLACEHOLDER.dob)
    .replace(PHONE_IN, PLACEHOLDER.phone)
    .replace(PHONE_LANDLINE, PLACEHOLDER.phone);
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed.length < 3) continue;
    // Full name and each part, so "Dr. Asha Verma" hides "Asha" and "Verma".
    for (const part of new Set([trimmed, ...trimmed.split(/\s+/)].filter((p) => p.length >= 3))) {
      out = out.replace(new RegExp(escapeRegExp(part), "gi"), PLACEHOLDER.name);
    }
  }
  return out;
}

/** HMAC-SHA256 pseudonym; deterministic for a given secret. */
export function hashIdentifier(value: string, secret: string): string {
  return `hmac:${createHmac("sha256", secret).update(value).digest("hex").slice(0, 16)}`;
}

function defaultSecret(): string | undefined {
  try {
    return serverEnv.TELEMETRY_HASH_SECRET;
  } catch {
    // An invalid ambient environment must not make redaction throw: failing
    // closed (full redaction) is always safe.
    return undefined;
  }
}

type Context = {
  secret?: string;
  names: string[];
  maxDepth: number;
  seen: Set<object>;
};

function redactString(
  value: string,
  key: string,
  context: Context,
  phi: boolean,
  idForced: boolean,
): string {
  const lower = key.toLowerCase();
  if (phi) return `[REDACTED:${value.length}]`;
  if (ALLOWED_KEYS.has(lower)) return value;
  if (idForced) {
    return context.secret ? hashIdentifier(value, context.secret) : "[REDACTED:ID]";
  }
  if (PHI_KEYS.has(lower)) return `[REDACTED:${value.length}]`;
  return scrubPii(value, context.names);
}

function isBinary(value: object): boolean {
  return value instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(value));
}

/** A key that is itself an identifier value (map keyed by user id, ObjectId). */
function looksLikeIdentifier(key: string): boolean {
  if (
    /^(?:user|org|patient|report|session|conversation|lab|sub|acct|txn|cus|price|prod|evt|msg|thread|doc|file|share|api|key)_[A-Za-z0-9_-]{2,}$/i.test(
      key,
    )
  ) {
    return true;
  }
  // Opaque tokens carry digits; a long English word does not. Pure-digit keys
  // are usually ids too. The heuristic is deliberately conservative: an
  // ambiguous short key like "abc123" is kept rather than mangled.
  if (/^\d{5,}$/.test(key)) return true;
  return key.length >= 10 && /\d/.test(key) && /^[A-Za-z0-9_-]+$/.test(key);
}

function redactKey(key: string, context: Context): string {
  const scrubbed = scrubPii(key, context.names);
  if (scrubbed !== key) return scrubbed;
  if (looksLikeIdentifier(key)) {
    return context.secret ? hashIdentifier(key, context.secret) : "[REDACTED:ID]";
  }
  return key;
}

function redactValue(
  value: unknown,
  key: string,
  context: Context,
  depth: number,
  forced = false,
  forcedId = false,
): unknown {
  const lower = key.toLowerCase();
  // A PHI-class key taints everything under it, including primitives that a
  // regex cannot recognise (a numeric phone, a numeric Aadhaar). An id key does
  // the same for identifier purposes.
  const phi = forced || PHI_KEYS.has(lower);
  const idForced = forcedId || isIdKey(key);

  if (typeof value === "string") return redactString(value, key, context, phi, idForced);
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    if (phi) return "[REDACTED]";
    if (ALLOWED_KEYS.has(lower)) return value;
    if (idForced) {
      return context.secret ? hashIdentifier(String(value), context.secret) : "[REDACTED:ID]";
    }
    return value;
  }
  if (typeof value !== "object") return value;
  if (isBinary(value)) return "[REDACTED:BINARY]";
  if (value instanceof Date) {
    // A Date is a leaf, not a container: it must never consume the `seen`
    // slot, or a second reference to the same date would read as a cycle.
    return redactString(value.toISOString(), key, context, phi, idForced);
  }
  if (value instanceof Error) {
    // An Error under a PHI or id key is a container of free text; nothing of it
    // is safe to keep.
    if (phi || idForced) return "[REDACTED]";
    return {
      name: value.name,
      message: scrubPii(value.message, context.names),
      stack: value.stack ? scrubPii(value.stack, context.names) : undefined,
    };
  }
  if (context.seen.has(value)) return "[Circular]";
  context.seen.add(value);
  if (depth >= context.maxDepth) {
    context.seen.delete(value);
    return "[REDACTED:DEPTH]";
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => redactValue(item, key, context, depth + 1, phi, idForced));
    context.seen.delete(value);
    return items;
  }
  const out: Record<string, unknown> = {};
  for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
    // Keys can be data too (a map keyed by email or user id). Scrub them, and
    // keep a collision suffix so no field silently disappears.
    const safeKey = redactKey(childKey, context);
    let outputKey = safeKey;
    for (let suffix = 2; Object.hasOwn(out, outputKey); suffix += 1) {
      outputKey = `${safeKey}_${suffix}`;
    }
    out[outputKey] = redactValue(childValue, childKey, context, depth + 1, phi, idForced);
  }
  context.seen.delete(value);
  return out;
}

/**
 * Deep-copy `input` with PHI removed. Never throws on ordinary data; cycles
 * become "[Circular]".
 */
export function redact<T>(input: T, options: RedactOptions = {}): T {
  const context: Context = {
    secret: options.secret ?? defaultSecret(),
    names: options.names ?? [],
    maxDepth: options.maxDepth ?? MAX_DEPTH_DEFAULT,
    seen: new Set(),
  };
  return redactValue(input, "", context, 0) as T;
}
