// P6 T6.9: server-side experiment flags.
//
// Evaluation order: kill switch -> PostHog (when configured) -> deterministic
// bucketing. The fallback is the same hash on every call, so a user never
// flips variants because the flag service was slow. A flag only ever returns
// a declared variant; nothing here changes clinical copy or the disclaimer.
//
// Launching an experiment to real users is a human decision: every flag starts
// at its control variant unless a kill switch is explicitly cleared.

import { createHash } from "node:crypto";
import { serverEnv } from "./env.ts";

export type Variant = { key: string; weight: number };

export type FlagDefinition = {
  description: string;
  variants: Variant[];
  /** What a human watches before widening the experiment. */
  guardrails: string[];
};

export const FLAGS = {
  paywall_copy: {
    description: "The wording on the paywall card shown at the second report.",
    variants: [
      { key: "control", weight: 50 },
      { key: "benefit", weight: 50 },
    ],
    guardrails: ["checkout_started rate", "support contacts", "refund rate"],
  },
  annual_default: {
    description: "Whether the pricing page highlights the annual plan by default.",
    variants: [
      { key: "monthly", weight: 50 },
      { key: "annual", weight: 50 },
    ],
    guardrails: ["plan mix", "trial cancellation", "refund rate"],
  },
  inr_price_points: {
    description: "Which INR price points the pricing page shows (proposed config).",
    variants: [
      { key: "catalog", weight: 50 },
      { key: "experiment", weight: 50 },
    ],
    guardrails: ["INR conversion", "ARPU by currency", "refund rate"],
  },
} satisfies Record<string, FlagDefinition>;

export type FlagKey = keyof typeof FLAGS;

/** The control variant: the first one declared. */
export function controlVariant(flag: FlagKey): string {
  return FLAGS[flag].variants[0].key;
}

export function killedFlags(raw: string | undefined = serverEnv.FLAG_KILL_SWITCHES): Set<string> {
  // Safe default: with nothing configured every flag stays at control. An
  // explicit `none` is the only way to enable all of them.
  if (!raw) return new Set(Object.keys(FLAGS));
  if (raw.trim().toLowerCase() === "none") return new Set();
  return new Set(
    raw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

export function isFlagKilled(flag: FlagKey, raw?: string): boolean {
  return killedFlags(raw).has(flag);
}

/** Stable [0, 1) for a (flag, user) pair: SHA-256 of the pair, first 32 bits. */
export function bucket(flag: string, userId: string): number {
  const digest = createHash("sha256").update(`${flag}:${userId}`).digest();
  return digest.readUInt32BE(0) / 2 ** 32;
}

export function fallbackVariant(flag: FlagKey, userId: string): string {
  const variants = FLAGS[flag].variants;
  const total = variants.reduce((sum, variant) => sum + variant.weight, 0);
  let point = bucket(flag, userId) * total;
  for (const variant of variants) {
    point -= variant.weight;
    if (point < 0) return variant.key;
  }
  return variants[variants.length - 1].key;
}

function declared(flag: FlagKey, key: unknown): key is string {
  return typeof key === "string" && FLAGS[flag].variants.some((variant) => variant.key === key);
}

type FetchLike = typeof fetch;

/**
 * PostHog's `/flags` endpoint when it is configured and reachable. Any
 * failure (no host, timeout, bad payload, undeclared variant) falls through to
 * the deterministic bucket.
 */
async function posthogVariant(
  flag: FlagKey,
  userId: string,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  const token = serverEnv.POSTHOG_API_KEY;
  const host = (serverEnv.POSTHOG_HOST ?? "").replace(/\/$/, "");
  if (!token || !host) return null;
  try {
    const url = `${host}/flags?v=2&token=${encodeURIComponent(token)}&distinct_id=${encodeURIComponent(userId)}`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      featureFlags?: Record<string, string | boolean | { variant?: string }>;
    };
    const raw = data.featureFlags?.[flag];
    const key = typeof raw === "object" && raw !== null ? raw.variant : raw;
    return declared(flag, key) ? key : null;
  } catch {
    return null;
  }
}

export async function getFlag(
  flag: FlagKey,
  userId: string,
  options: { fetchImpl?: FetchLike; killSwitches?: string } = {},
): Promise<string> {
  if (isFlagKilled(flag, options.killSwitches)) return controlVariant(flag);
  const remote = await posthogVariant(flag, userId, options.fetchImpl);
  return remote ?? fallbackVariant(flag, userId);
}
