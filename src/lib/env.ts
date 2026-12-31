// T0.6 - single source of truth for environment configuration.
//
// Every server-side read of `process.env` in `src/**` goes through `serverEnv`
// (and client-visible values through `clientEnv`), so a missing or unsafe
// variable fails with one clear message instead of an undefined at runtime.
// ESLint forbids new `process.env` reads outside this file and
// `src/instrumentation.ts` (see eslint.config.mjs), and
// `tests/no-stray-env.test.mjs` enforces the same rule for the whole repo.
//
// Design notes:
// - Parsing is lazy and cached: importing this module must never throw, because
//   `next build` imports it while rendering pages. The boot-critical checks run
//   explicitly from `src/instrumentation.ts` in production.
// - The proxy keeps call sites as `serverEnv.MONGO_URI`, so the migration from
//   `serverEnv.X` stays mechanical and reviewable.
import { z } from "zod";

const trimmed = z.string().trim();
const optionalString = trimmed.optional().transform((value) => value || undefined);
/** Trimming only; use `mongoUri` for the connection string's shape check. */
const optionalTrimmed = trimmed.optional().transform((value) => value || undefined);
const mongoUri = optionalTrimmed.refine(
  (value) => value === undefined || /^(mongodb|mongodb\+srv):\/\//.test(value),
  "MONGO_URI must be a mongodb:// or mongodb+srv:// connection string",
);

/**
 * Model providers allowed to receive PHI. Groq is hosted opt-in only
 * (refused for PHI tasks without ALLOW_HOSTED_PHI_LLM, refused in
 * production unconditionally - see gap B).
 *
 * Only providers the runtime can actually serve are listed: `getLLM()` in
 * src/lib/llm.ts serves `gateway` (self-hosted OpenAI-compatible
 * vLLM/LiteLLM endpoint) and opt-in `groq` (see ADR-0045 for pre-release).
 */
export const PHI_ALLOWED_PROVIDERS = ["gateway", "groq"] as const;

const BLOCKED_HOSTED_LLM_HOSTS = [
  "api.groq.com",
  "api.openai.com",
  "api.anthropic.com",
  "generativelanguage.googleapis.com",
  "api.mistral.ai",
  "api.together.xyz",
  "api.fireworks.ai",
  "openrouter.ai",
] as const;

function isPrivateOrLocalGatewayHost(host: string): boolean {
  if (
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host.endsWith(".internal") ||
    host.endsWith(".cluster.local") ||
    (!host.includes(".") && /^[a-z][a-z0-9-]*$/i.test(host))
  ) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  if (m.slice(1).some((part) => /^0\d/.test(part))) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Validate a self-hosted OpenAI-compatible LLM gateway URL (N7).
 * Enforces http/https only, blocks credentials/query/hash, refuses known hosted
 * LLM APIs in production, and requires HTTPS outside loopback/private hosts in prod.
 */
export function assertAllowedGatewayUrl(
  baseUrl: string,
  nodeEnv: string = "production",
  label: string = "LLM_GATEWAY_BASE_URL",
): void {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must use http: or https: (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`${label} must not include credentials, query strings, or fragments`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (nodeEnv === "production") {
    if (BLOCKED_HOSTED_LLM_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      throw new Error(
        `Unsafe production configuration: ${label} cannot target hosted LLM host ${host} (N7).`,
      );
    }
    if (parsed.protocol !== "https:" && !isPrivateOrLocalGatewayHost(host)) {
      throw new Error(
        `Unsafe production configuration: ${label} must use HTTPS or a private cluster/loopback host (got ${host}).`,
      );
    }
  }
}
const serverSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

    // Boot-critical in production (enforced by assertProductionReady).
    MONGO_URI: mongoUri,
    // Separate HMAC key used to pseudonymize IP addresses in audit records.
    AUDIT_HASH_SECRET: optionalString,
    AUDIT_HASH_SECRET_PREVIOUS: optionalString,
    // KMS / envelope encryption (T2.3).
    KMS_PROVIDER: z.enum(["local", "vault", "aws"]).optional(),
    LOCAL_KMS_MASTER_KEY: optionalString,
    VAULT_ADDR: optionalString,
    VAULT_TOKEN: optionalString,
    VAULT_TRANSIT_KEY: optionalString,
    AWS_KMS_KEY_ID: optionalString,
    AWS_KMS_REGION: optionalString,
    // Explicit credentials for the default AWS KMS SDK client
    // (createAwsKmsClientLikeFromEnv). No SDK default credential chain /
    // IMDS fallback is used for KMS; both vars must be present together.
    AWS_KMS_ACCESS_KEY_ID: optionalString,
    AWS_KMS_SECRET_ACCESS_KEY: optionalString,
    AWS_KMS_SESSION_TOKEN: optionalString,
    // Optional Cloudflare Turnstile secret for signup/abuse gates (T2.18).
    TURNSTILE_SECRET_KEY: optionalString,
    TELEMETRY_HASH_SECRET: optionalString,
    LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]).optional(),
    // Opt-in tracing: without it the OTel SDK is never started.
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalString,
    // Self-hosted Langfuse (Goal 7/7): OTLP traces to
    // <LANGFUSE_HOST>/api/public/otel/v1/traces with Basic auth.
    ADMIN_USER_IDS: optionalString,
    LANGFUSE_HOST: optionalString,
    LANGFUSE_PUBLIC_KEY: optionalString,
    LANGFUSE_SECRET_KEY: optionalString,
    // Product analytics is server-side capture only; no key means no events.
    POSTHOG_API_KEY: optionalString,
    POSTHOG_HOST: optionalString,
    // Error tracking is off unless a Sentry-compatible DSN is configured.
    SENTRY_DSN: optionalString,
    ALLOW_DEVELOPMENT_FIXTURES: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    // Opt-in Next.js output mode ("standalone" for the self-hosted Dockerfile, T9.10).
    NEXT_OUTPUT: z.enum(["standalone", ""]).optional(),
    AI_PROVIDER: z.enum(PHI_ALLOWED_PROVIDERS).default("gateway"),
    // Hosted-LLM opt-in (Goal 2/7 gap B): PHI tasks refuse hosted providers
    // unless this is explicitly "true". Intended only for non-PHI, staging,
    // or synthetic runs; production additionally requires
    // PRE_RELEASE_ALLOW_HOSTED_LLM=true (ADR-0045).
    ALLOW_HOSTED_PHI_LLM: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    // Explicit second key for limited pre-release / early-access deployments
    // using Groq free tier with automatic egress PII scrubbing (ADR-0045).
    // Never satisfies regulated production PHI requirements (HA-016).
    PRE_RELEASE_ALLOW_HOSTED_LLM: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    // Secondary-feature flags (ADR-0016): default on; set "false" to
    // disable a secondary surface (voice/appointments/meds/chat/Lab API)
    // without a deploy. The core wedge is never flag-gated.
    FEATURE_LOCAL_ATLAS_REVIEW: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_ANATOMY_GUIDANCE: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value !== "false"),
    FEATURE_VOICE: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value !== "false"),
    // Live camera + voice assistant (ADR-0050): ephemeral single-frame vision + STT.
    FEATURE_VOICE_VISION: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value !== "false"),
    FEATURE_APPOINTMENTS: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value !== "false"),
    FEATURE_MEDICATIONS: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value !== "false"),
    FEATURE_RECORD_CHAT: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value !== "false"),
    FEATURE_LAB_API: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value !== "false"),
    // Stage-3 capabilities are default-OFF: only an explicit "true" enables.
    FEATURE_VISIT_PREPARATION: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_HEALTH_TIMELINE: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_GLOSSARY: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_HEALTH_TASKS: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_LANGUAGE_ACCESS: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_FAMILY_VAULT: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_DOCUMENT_ORGANIZER: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    FEATURE_EMERGENCY_CARD: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),

    // Clerk.
    CLERK_SECRET_KEY: optionalString,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: optionalString,
    NEXT_PUBLIC_CLERK_SIGN_IN_URL: optionalString,
    NEXT_PUBLIC_CLERK_SIGN_UP_URL: optionalString,
    NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL: optionalString,
    NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL: optionalString,

    // Cloudinary (transitional PHI storage until T2.8).
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,

    // OCR + LLM providers.
    MISTRAL_API_KEY: optionalString,
    MISTRAL_OCR_MODEL: optionalString,
    GROQ_API_KEY: optionalString,
    GROQ_MODEL: optionalString,
    GROQ_CHAT_MODEL: optionalString,
    GROQ_EXTRACT_MODEL: optionalString,
    GROQ_SUMMARY_MODEL: optionalString,
    GROQ_ENRICH_MODEL: optionalString,
    // Multimodal vision & speech-to-text models (ADR-0050; optional overrides).
    GROQ_VISION_MODEL: optionalString,
    GROQ_STT_MODEL: optionalString,
    // Self-hosted OpenAI-compatible inference gateway (T3.1: vLLM / LiteLLM).
    LLM_GATEWAY_BASE_URL: optionalString,
    LLM_GATEWAY_FALLBACK_BASE_URL: optionalString,
    VLLM_BASE_URL: optionalString,
    LLM_GATEWAY_API_KEY: optionalString,
    LLM_GATEWAY_MODEL: optionalString,
    LLM_GATEWAY_VISION_MODEL: optionalString,
    // T5.8 cost accounting: JSON map model -> {inputPerMTokUsd,
    // outputPerMTokUsd} (USD per 1M tokens). Unset/invalid = costs
    // recorded as null (unknown), tokens still ledgered.
    LLM_COST_RATES_JSON: optionalString,
    // Shared secret for the /api/health readiness probe (full provider check).
    // Without it, /api/health is liveness-only and never calls upstream.
    HEALTH_PROBE_SECRET: optionalString,

    // Billing.
    STRIPE_SECRET_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,
    STRIPE_PRO_PRICE_ID: optionalString,
    STRIPE_LAB_PRICE_ID: optionalString,
    STRIPE_LAB_USAGE_PRICE_ID: optionalString,
    STRIPE_LAB_METER_EVENT_NAME: optionalString,

    // Voice channel (shared with the Cloudflare Worker).
    VOICE_CAPABILITY_SECRET: optionalString,
    VOICE_CAPABILITY_SECRET_PREVIOUS: optionalString,
    VOICE_SERVICE_SECRET: optionalString,
    VOICE_SERVICE_SECRET_PREVIOUS: optionalString,
    CLOUDFLARE_VOICE_WORKER_URL: optionalString,

    // Retest reminders (P6 T6.4). Without the secret nothing is sent; without
    // the Resend key the sweep reports no transport instead of pretending.
    RESEND_API_KEY: optionalString,
    EMAIL_FROM: optionalString,
    REMINDER_SECRET: optionalString,
    REMINDER_SECRET_PREVIOUS: optionalString,
    RETENTION_SECRET: optionalString,
    RETENTION_SECRET_PREVIOUS: optionalString,

    // Storage provider (P6): Cloudinary stays the default; a self-hosted
    // S3-compatible store is selected explicitly.
    STORAGE_PROVIDER: z
      .enum(["cloudinary", "s3"])
      .optional()
      .transform((value) => value || "cloudinary"),
    S3_ENDPOINT: optionalString,
    S3_BUCKET: optionalString,
    S3_ACCESS_KEY_ID: optionalString,
    S3_SECRET_ACCESS_KEY: optionalString,
    S3_REGION: optionalString,

    // Billing providers (P6 T6.6): Razorpay serves INR/UPI. Missing keys make
    // that provider unavailable, never silently fall back to Stripe.
    // Live billing keys are refused unless this is exactly "true"
    // (HA-010: Vedant supplies live keys; test mode is the default).
    ALLOW_LIVE_BILLING: optionalString,
    // Per-task AI kill switches (Goal 6/7): "true" disables that LLM task
    // immediately (coded AiProviderKilledError), independent of provider.
    AI_KILL_EXTRACT: optionalString,
    AI_KILL_ENRICH: optionalString,
    AI_KILL_SUMMARY: optionalString,
    AI_KILL_VISUALIZE: optionalString,
    AI_KILL_CHAT: optionalString,
    AI_KILL_TRIAGE: optionalString,
    AI_KILL_TRANSLATE: optionalString,
    AI_KILL_SCHEDULER: optionalString,
    AI_KILL_FOLLOW_UP: optionalString,
    AI_MONTHLY_CALL_CAP_PER_USER: optionalString,
    RAZORPAY_KEY_ID: optionalString,
    RAZORPAY_KEY_SECRET: optionalString,
    RAZORPAY_WEBHOOK_SECRET: optionalString,
    RAZORPAY_PRO_PLAN_ID_MONTHLY: optionalString,
    RAZORPAY_PRO_PLAN_ID_ANNUAL: optionalString,
    RAZORPAY_LAB_PLAN_ID_MONTHLY: optionalString,
    RAZORPAY_LAB_PLAN_ID_ANNUAL: optionalString,

    // Product behaviour.
    APPOINTMENT_TIME_ZONE: trimmed.optional().transform((value) => value || "Asia/Kolkata"),
    // Experiments (P6 T6.9): comma-separated flags forced to control; `none`
    // enables all, unset kills all.
    FLAG_KILL_SWITCHES: optionalString,
  })
  .superRefine((value, ctx) => {
    // Per-value safety only. Production completeness (which keys must exist to
    // serve traffic) is enforced once, at boot, by assertProductionReady: a
    // missing key must never make an unrelated read fail.
    const isProduction = value.NODE_ENV === "production";
    const requireLength = (
      key:
        | "AUDIT_HASH_SECRET"
        | "AUDIT_HASH_SECRET_PREVIOUS"
        | "VOICE_CAPABILITY_SECRET"
        | "VOICE_CAPABILITY_SECRET_PREVIOUS"
        | "VOICE_SERVICE_SECRET"
        | "VOICE_SERVICE_SECRET_PREVIOUS"
        | "REMINDER_SECRET"
        | "REMINDER_SECRET_PREVIOUS"
        | "RETENTION_SECRET"
        | "RETENTION_SECRET_PREVIOUS",
    ) => {
      const secret = value[key];
      if (secret && Buffer.byteLength(secret, "utf8") < 32) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `${key} must be at least 32 bytes (got ${Buffer.byteLength(secret, "utf8")})`,
        });
      }
    };

    requireLength("AUDIT_HASH_SECRET");
    requireLength("AUDIT_HASH_SECRET_PREVIOUS");
    requireLength("VOICE_CAPABILITY_SECRET");
    requireLength("VOICE_CAPABILITY_SECRET_PREVIOUS");
    requireLength("VOICE_SERVICE_SECRET");
    requireLength("VOICE_SERVICE_SECRET_PREVIOUS");
    requireLength("REMINDER_SECRET");
    requireLength("REMINDER_SECRET_PREVIOUS");
    requireLength("RETENTION_SECRET");
    requireLength("RETENTION_SECRET_PREVIOUS");

    if (isProduction && value.ALLOW_DEVELOPMENT_FIXTURES) {
      ctx.addIssue({
        code: "custom",
        path: ["ALLOW_DEVELOPMENT_FIXTURES"],
        message: "ALLOW_DEVELOPMENT_FIXTURES must not be enabled in production",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverSchema>;

const clientSchema = z.object({
  NEXT_PUBLIC_APP_URL: optionalTrimmed,
  NEXT_PUBLIC_SUPPORT_EMAIL: optionalString,
});

export type ClientEnv = z.infer<typeof clientSchema>;

function readSource(
  source?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return source ?? (typeof process === "undefined" ? {} : process.env);
}

export type ValidationResult = { ok: true; env: ServerEnv } | { ok: false; issues: string[] };

/**
 * Read one variable without validating the whole environment.
 *
 * Guards that must explain themselves should not rely on a schema failure to
 * produce their error: when the environment is invalid *because of* the very
 * flag being checked, a validating read throws a different message and hides
 * the cause. Development fixtures use this so their refusal is specific.
 */
export function readRawEnv(key: string): string | undefined {
  return process.env[key];
}

/**
 * Parse the server environment without throwing.
 * `source` lets tests pass an explicit environment instead of mutating process.env.
 */
export function validateServerEnv(source?: Record<string, string | undefined>): ValidationResult {
  const result = serverSchema.safeParse(readSource(source));
  if (result.success) return { ok: true, env: result.data };
  return {
    ok: false,
    issues: result.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    ),
  };
}

/**
 * Parse and validate the server environment.
 *
 * Deliberately *not* cached: tests and scripts mutate `process.env` at runtime,
 * and a cached snapshot would silently serve stale configuration (that exact
 * bug broke the per-task model-override tests during T0.6). A ~30-key zod parse
 * costs microseconds (measured ~19us), which is irrelevant next to the network
 * calls that read these values, so correctness wins.
 *
 * Scope note: one *unsafe value* anywhere (for example a too-short
 * AUDIT_HASH_SECRET) fails every read, because the schema is validated as a
 * whole. That is deliberate — an unsafe secret must never be used, even from a
 * read that does not need it — and it is contained by the boot gate, which
 * rejects that configuration before any request is served.
 */
export function getServerEnv(source?: Record<string, string | undefined>): ServerEnv {
  const result = validateServerEnv(source);
  if (!result.ok) {
    throw new Error(
      `Invalid server environment configuration:\n- ${result.issues.join("\n- ")}\n` +
        "Copy .env.example and set the missing values (see README local setup).",
    );
  }
  return result.env;
}

/** Server configuration. Reads are lazy: importing this never throws. */
export const serverEnv: ServerEnv = new Proxy({} as ServerEnv, {
  get: (_target, property) => Reflect.get(getServerEnv(), property),
  has: (_target, property) => Reflect.has(getServerEnv(), property),
  ownKeys: () => Reflect.ownKeys(getServerEnv()),
  getOwnPropertyDescriptor: (_target, property) =>
    Reflect.getOwnPropertyDescriptor(getServerEnv(), property),
});

/**
 * Values safe to expose to the browser.
 *
 * Server-side only, even though every key is `NEXT_PUBLIC_*`. Next.js inlines
 * those variables at build time; at runtime `process.env` is empty in the
 * browser, so importing this from a `"use client"` module would silently yield
 * `undefined` for every value. No client component does today; keep it that way.
 */
export function getClientEnv(source?: Record<string, string | undefined>): ClientEnv {
  const parsed = clientSchema.safeParse(readSource(source));
  if (parsed.success) return parsed.data;
  return {} as ClientEnv;
}

export const clientEnv: ClientEnv = new Proxy({} as ClientEnv, {
  get: (_target, property) => Reflect.get(getClientEnv(), property),
  has: (_target, property) => Reflect.has(getClientEnv(), property),
});

/**
 * Boot gate used by `src/instrumentation.ts`.
 *
 * Two levels of checking, deliberately separated:
 * 1. Shape/unsafe-value checks live in the schema, so reading one variable can
 *    never be blocked by an unrelated missing variable (focused tests and
 *    single-purpose routes stay precise).
 * 2. Completeness for a production deployment is enforced here, at boot, where
 *    failing fast actually helps.
 */
export function assertProductionReady(source?: Record<string, string | undefined>): ServerEnv {
  const result = validateServerEnv(source);
  if (!result.ok) {
    throw new Error(
      `Invalid server environment configuration:\n- ${result.issues.join("\n- ")}\n` +
        "Copy .env.example and set the missing values (see README local setup).",
    );
  }

  const env = result.env;
  if (env.NODE_ENV === "production") {
    const missing = (
      [
        ["MONGO_URI", env.MONGO_URI],
        ["CLERK_SECRET_KEY", env.CLERK_SECRET_KEY],
        ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY],
        // Required because hashAuditIp silently degrades to `undefined` without it,
        // which would disable IP pseudonymisation in audit records (N5).
        ["AUDIT_HASH_SECRET", env.AUDIT_HASH_SECRET],
      ] as const
    )
      .filter(([, value]) => !value)
      .map(([key]) => `${key} is required in production`);

    if (missing.length > 0) {
      throw new Error(
        `Incomplete production environment:\n- ${missing.join("\n- ")}\n` +
          "Set the missing values in the deployment secret store (see docs/agent/HUMAN_ACTIONS.md).",
      );
    }
    if (env.ALLOW_DEVELOPMENT_FIXTURES) {
      throw new Error(
        "Unsafe production configuration: ALLOW_DEVELOPMENT_FIXTURES must not be enabled in production.",
      );
    }
    if (env.AI_PROVIDER === "groq") {
      const preReleaseAllowed =
        env.ALLOW_HOSTED_PHI_LLM &&
        env.PRE_RELEASE_ALLOW_HOSTED_LLM &&
        Boolean(env.GROQ_API_KEY) &&
        Boolean(env.GROQ_MODEL?.trim());
      if (!preReleaseAllowed) {
        // Fail closed at boot (production): hosted inference is refused in
        // production unless BOTH ALLOW_HOSTED_PHI_LLM=true and
        // PRE_RELEASE_ALLOW_HOSTED_LLM=true are set with GROQ_API_KEY and
        // GROQ_MODEL (ADR-0045). getLLM enforces the same rule per call.
        throw new Error(
          "Unsafe production configuration: AI_PROVIDER=groq is refused in production - PHI must stay on the self-hosted provider. " +
            "Use AI_PROVIDER=gateway. (ALLOW_HOSTED_PHI_LLM is a non-production synthetic/staging opt-in only; " +
            "limited pre-release additionally requires PRE_RELEASE_ALLOW_HOSTED_LLM=true, GROQ_API_KEY, and GROQ_MODEL per ADR-0045.)",
        );
      }
      console.warn(
        "[pre-release] AI_PROVIDER=groq enabled with egress PII scrubbing (ADR-0045). " +
          "Move to self-hosted gateway (HA-016) before regulated production PHI.",
      );
    }
    if (env.KMS_PROVIDER === "local") {
      throw new Error(
        "Unsafe production configuration: KMS_PROVIDER=local is refused in production. Use vault.",
      );
    }
    if (env.KMS_PROVIDER === "aws") {
      // HA-015: the @aws-sdk/client-kms adapter is wired and reachable
      // outside production (createKmsFromEnv builds it from AWS_KMS_*
      // credentials), but production boot stays refused until real
      // ap-south-1 KMS credentials are provisioned and verified under
      // HA-015. Removing this refusal requires that verification, not
      // merely the wiring landing; lift it together with the matching
      // default-client gate in createKmsFromEnv.
      throw new Error(
        "Incomplete production configuration: KMS_PROVIDER=aws is refused in production until HA-015 AWS KMS credentials are provisioned and verified (use vault).",
      );
    }
    if (env.AI_PROVIDER === "gateway") {
      const gatewayLabel = env.LLM_GATEWAY_BASE_URL?.trim()
        ? "LLM_GATEWAY_BASE_URL"
        : "VLLM_BASE_URL";
      const gatewayBase = env.LLM_GATEWAY_BASE_URL?.trim() || env.VLLM_BASE_URL?.trim();
      if (!gatewayBase) {
        throw new Error(
          "Incomplete production environment:\n- LLM_GATEWAY_BASE_URL (or VLLM_BASE_URL) is required when AI_PROVIDER=gateway.",
        );
      }
      if (!env.LLM_GATEWAY_MODEL?.trim()) {
        throw new Error(
          "Incomplete production environment:\n- LLM_GATEWAY_MODEL is required when AI_PROVIDER=gateway.",
        );
      }
      assertAllowedGatewayUrl(gatewayBase, env.NODE_ENV, gatewayLabel);
      if (env.LLM_GATEWAY_FALLBACK_BASE_URL?.trim()) {
        assertAllowedGatewayUrl(
          env.LLM_GATEWAY_FALLBACK_BASE_URL.trim(),
          env.NODE_ENV,
          "LLM_GATEWAY_FALLBACK_BASE_URL",
        );
      }
    }
    if (env.HEALTH_PROBE_SECRET && env.HEALTH_PROBE_SECRET.length < 16) {
      throw new Error(
        "Unsafe production configuration: HEALTH_PROBE_SECRET must be at least 16 characters when set.",
      );
    }
  }
  return env;
}
