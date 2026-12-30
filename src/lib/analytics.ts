// P5 T5.6 — product analytics with an event allowlist.
//
// The product may never infer a health condition from analytics, so the rule is
// stronger than "redact": only the events and properties declared here can be
// sent at all. Anything else is dropped before it reaches a transport.
//
// - No PostHog SDK is installed. That is deliberate: autocapture and session
//   replay cannot be turned on by accident, and there is no third-party script
//   on a page that shows PHI. The default transport is the PostHog capture API.
// - The person id is always HMAC-pseudonymized (T5.1), never a Clerk id or an
//   email; no person properties are ever set.
// - Analysis functions live in docs/analytics/FUNNELS.md (T5.6 acceptance).
//
// See docs/adr/0011-product-analytics-allowlist.md for the decision record.
import { serverEnv } from "./env.ts";
import { hashIdentifier, scrubPii } from "./redact.ts";

type PropSpec =
  | { type: "string"; enum?: readonly string[]; maxLength?: number; required?: boolean }
  | { type: "number"; min?: number; max?: number; required?: boolean }
  | { type: "boolean"; required?: boolean };

const DURATION_BUCKETS = ["under_10s", "10_30s", "30_60s", "over_60s"] as const;
const MODALITIES = ["pdf", "image"] as const;
/**
 * Error classes are a closed list, not `err.message`: a message can carry a
 * patient name or lab text that no regex would catch.
 */
export const ERROR_CLASSES = [
  "Error",
  "TypeError",
  "RangeError",
  "TimeoutError",
  "AbortError",
  "ValidationError",
  "MongoServerError",
  "StripeError",
  "Unknown",
] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];
/** Collapse any thrown value to an allowlisted class. */
export function errorClassOf(error: unknown): ErrorClass {
  const name = error instanceof Error ? error.name : "";
  return (ERROR_CLASSES as readonly string[]).includes(name) ? (name as ErrorClass) : "Unknown";
}
const PAYWALL_FEATURES = ["trends", "share", "packet", "api", "voice", "chat"] as const;

/**
 * The complete event vocabulary. A property not listed for its event is not
 * allowed, even if it looks harmless: analyte names and values are exactly what
 * this list must never grow to include.
 */
export const EVENT_SPECS = {
  signup_completed: {},
  onboarding_goal_selected: {
    goal: {
      type: "string",
      enum: ["understand_one", "track_condition", "family_member"],
      required: true,
    },
  },
  sample_report_viewed: {},
  report_upload_started: { modality: { type: "string", enum: MODALITIES } },
  report_processed: {
    pages: { type: "number", min: 1, max: 10_000 },
    modality: { type: "string", enum: MODALITIES },
    durationBucket: { type: "string", enum: DURATION_BUCKETS },
    success: { type: "boolean", required: true },
  },
  report_failed: { errorClass: { type: "string", enum: ERROR_CLASSES, required: true } },
  results_viewed: { surface: { type: "string", enum: ["dashboard", "share", "packet"] } },
  trend_viewed: { series: { type: "number", min: 0, max: 1_000 } },
  share_created: {},
  packet_downloaded: {},
  paywall_shown: { feature: { type: "string", enum: PAYWALL_FEATURES, required: true } },
  checkout_started: { plan: { type: "string", enum: ["pro", "lab"] } },
  subscription_started: { plan: { type: "string", enum: ["pro", "lab"] } },
  subscription_canceled: { plan: { type: "string", enum: ["pro", "lab"] } },
  reminder_sent: { kind: { type: "string", enum: ["retest"] } },
  reminder_clicked: { kind: { type: "string", enum: ["retest"] } },
  api_key_created: {},
  api_report_processed: {
    pages: { type: "number", min: 1, max: 10_000 },
    durationBucket: { type: "string", enum: DURATION_BUCKETS },
  },
} satisfies Record<string, Record<string, PropSpec>>;

export type AnalyticsEvent = keyof typeof EVENT_SPECS;

export type AnalyticsPayload = {
  event: AnalyticsEvent;
  properties: Record<string, string | number | boolean>;
  /** HMAC pseudonym, never a raw identifier. */
  distinctId: string;
  timestamp: string;
};

export type AnalyticsTransport = (payload: AnalyticsPayload) => Promise<boolean>;

export type ValidationResult =
  | { ok: true; properties: Record<string, string | number | boolean> }
  | { ok: false; errors: string[] };

const MAX_STRING = 128;

/** Validate an event and its properties against the allowlist. */
export function validateEvent(
  event: string,
  props: Record<string, unknown> = {},
): ValidationResult {
  const spec = (EVENT_SPECS as Record<string, Record<string, PropSpec>>)[event];
  if (!spec) return { ok: false, errors: [`event "${event}" is not allowlisted`] };
  const errors: string[] = [];
  const properties: Record<string, string | number | boolean> = {};

  for (const [key, value] of Object.entries(props)) {
    const rule = spec[key];
    if (!rule) {
      errors.push(`property "${key}" is not allowlisted for ${event}`);
      continue;
    }
    if (rule.type === "string") {
      if (typeof value !== "string") {
        errors.push(`property "${key}" must be a string`);
        continue;
      }
      if (rule.enum && !rule.enum.includes(value)) {
        errors.push(`property "${key}" must be one of ${rule.enum.join(", ")}`);
        continue;
      }
      const limit = rule.maxLength ?? MAX_STRING;
      if (value.length > limit) {
        errors.push(`property "${key}" is longer than ${limit}`);
        continue;
      }
      // Belt and braces: a value that the PHI scrubber would rewrite is never sent.
      if (scrubPii(value) !== value) {
        errors.push(`property "${key}" looks like it carries PII`);
        continue;
      }
      properties[key] = value;
    } else if (rule.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push(`property "${key}" must be a finite number`);
        continue;
      }
      if (rule.min !== undefined && value < rule.min) {
        errors.push(`property "${key}" is below ${rule.min}`);
        continue;
      }
      if (rule.max !== undefined && value > rule.max) {
        errors.push(`property "${key}" is above ${rule.max}`);
        continue;
      }
      properties[key] = value;
    } else {
      if (typeof value !== "boolean") {
        errors.push(`property "${key}" must be a boolean`);
        continue;
      }
      properties[key] = value;
    }
  }

  for (const [key, rule] of Object.entries(spec)) {
    if (rule.required && !(key in properties)) errors.push(`property "${key}" is required`);
  }

  return errors.length ? { ok: false, errors } : { ok: true, properties };
}

function safeSecret(): string | undefined {
  try {
    return serverEnv.TELEMETRY_HASH_SECRET;
  } catch {
    return undefined;
  }
}

function defaultTransport(): AnalyticsTransport | null {
  let apiKey: string | undefined;
  let host = "https://us.i.posthog.com";
  try {
    apiKey = serverEnv.POSTHOG_API_KEY;
    if (serverEnv.POSTHOG_HOST) host = serverEnv.POSTHOG_HOST.replace(/\/+$/, "");
  } catch {
    return null;
  }
  if (!apiKey) return null;
  return async (payload) => {
    try {
      const response = await fetch(`${host}/capture/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          event: payload.event,
          distinct_id: payload.distinctId,
          properties: payload.properties,
          timestamp: payload.timestamp,
        }),
        signal: AbortSignal.timeout(3000),
      });
      return response.ok;
    } catch {
      // Analytics must never break a user flow.
      return false;
    }
  };
}

/**
 * Send one allowlisted event. Returns false (and sends nothing) for an unknown
 * event, a non-allowlisted or malformed property, a missing hash secret, or no
 * configured transport. Never throws.
 */
export async function track(
  event: AnalyticsEvent,
  props: Record<string, unknown> = {},
  options: { distinctId: string; transport?: AnalyticsTransport; secret?: string },
): Promise<boolean> {
  const validation = validateEvent(event, props);
  if (!validation.ok) return false;
  // DPDP analytics consent (Goal 6/7): a user who withdrew analytics
  // consent gets no events. Only the production path checks the DB;
  // injected transports are tests/fixtures. Fail closed on lookup error.
  if (!options.transport) {
    try {
      const { consentWithdrawn } = await import("./consent.ts");
      if (await consentWithdrawn(options.distinctId, "analytics")) return false;
    } catch {
      return false;
    }
  }
  const secret = options.secret ?? safeSecret();
  if (!secret || !options.distinctId) return false;
  const transport = options.transport ?? defaultTransport();
  if (!transport) return false;
  try {
    return await transport({
      event,
      properties: validation.properties,
      distinctId: hashIdentifier(options.distinctId, secret),
      timestamp: new Date().toISOString(),
    });
  } catch {
    return false;
  }
}

/** A short, non-identifying duration bucket for process events. */
export function durationBucket(milliseconds: number): (typeof DURATION_BUCKETS)[number] {
  if (milliseconds < 10_000) return "under_10s";
  if (milliseconds < 30_000) return "10_30s";
  if (milliseconds < 60_000) return "30_60s";
  return "over_60s";
}
