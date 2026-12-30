// Shared environment handling for the browser e2e suite.
//
// Playwright workers do not read the app's .env automatically (Next.js does,
// for the dev server it spawns). This module loads the Clerk keys the e2e
// suite needs — by name only, never logged — from the process environment or
// from .env.local / .env, in that precedence order. Shell/CI values win over
// file values; file values only fill gaps.
//
// There is deliberately no auth bypass here: when usable dev-instance keys
// are absent or look like placeholders, `clerkKeysStatus().usable` is false
// and the signed-in specs skip with a visible reason (HA-006).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Env var names the e2e suite reads. Values are never printed or logged. */
const E2E_ENV_KEYS = [
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
  "CLERK_E2E_PUBLISHABLE_KEY",
  "CLERK_E2E_SECRET_KEY",
  "NEXT_PUBLIC_CLERK_SIGN_IN_URL",
  "NEXT_PUBLIC_CLERK_SIGN_UP_URL",
  "NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL",
  "NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL",
] as const;

let loaded = false;

/** Minimal .env parser: fills unset process.env entries for E2E_ENV_KEYS. */
export function loadE2eEnv(): void {
  if (loaded) return;
  loaded = true;
  for (const file of [".env.local", ".env"]) {
    const path = resolve(process.cwd(), file);
    if (!existsSync(path)) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (!(E2E_ENV_KEYS as readonly string[]).includes(key)) continue;
      if (process.env[key] !== undefined) continue;
      let value = rawValue.trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  }
}

const PLACEHOLDER_LIKE = /placeholder|your[-_]|xxx|changeme|replace[-_ ]?me|test123/i;

function looksLikeDevPublishableKey(value: string | undefined): boolean {
  return Boolean(
    value && value.startsWith("pk_test_") && value.length >= 32 && !PLACEHOLDER_LIKE.test(value),
  );
}

function looksLikeDevSecretKey(value: string | undefined): boolean {
  return Boolean(
    value && value.startsWith("sk_test_") && value.length >= 32 && !PLACEHOLDER_LIKE.test(value),
  );
}

export interface ClerkKeysStatus {
  /** True only when both keys look like usable Clerk dev-instance keys. */
  usable: boolean;
  /** Human-readable, value-free explanation when not usable. */
  reason: string;
}

/**
 * Whether the configured Clerk keys can drive @clerk/testing against a dev
 * instance. Production (live) keys are rejected: testing tokens only exist
 * for dev instances, and clerkSetup refuses them too.
 */
export function clerkKeysStatus(): ClerkKeysStatus {
  loadE2eEnv();
  const publishable =
    process.env.CLERK_E2E_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secret = process.env.CLERK_E2E_SECRET_KEY ?? process.env.CLERK_SECRET_KEY;

  if (!looksLikeDevPublishableKey(publishable)) {
    return {
      usable: false,
      reason: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is absent or is not a pk_test_ dev-instance key",
    };
  }
  if (!looksLikeDevSecretKey(secret)) {
    return {
      usable: false,
      reason: "CLERK_SECRET_KEY is absent or is not a sk_test_ dev-instance key",
    };
  }
  return { usable: true, reason: "" };
}

/** Visible skip reason used by every credential-gated spec. */
export const CLERK_SKIP_REASON =
  "requires usable Clerk dev-instance keys (pk_test_/sk_test_) in the environment or .env; " +
  "queued as a human action (HA-006)";

/**
 * Synthetic e2e user identity. This is not a real person and holds no PHI;
 * global setup creates it in the Clerk dev instance if it does not exist.
 * Override with E2E_CLERK_USER_EMAIL to target a different synthetic user.
 */
export function e2eUserEmail(): string {
  return process.env.E2E_CLERK_USER_EMAIL || "mediclarity-e2e+clerk_test@example.com";
}

/** Dev-instance secret key for e2e user setup (never logged). Bench scripts
 * under scripts/benchmarks/ cannot read env directly (no-stray-env guard),
 * so they resolve the key through here like e2eUserEmail(). */
export function e2eClerkSecretKey(): string | undefined {
  loadE2eEnv();
  return process.env.CLERK_E2E_SECRET_KEY ?? process.env.CLERK_SECRET_KEY;
}

/** Extract a safe, value-free message from an unknown thrown error. */
export function safeErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
