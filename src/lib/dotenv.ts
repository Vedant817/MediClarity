// T0.6 — `.env` bootstrap for code that runs outside Next.js.
//
// Next.js loads `.env` itself at runtime; plain `node` (seeders, scripts, CLI
// helpers) does not, so those entry points call `loadDotEnvIntoProcess()` once
// before reading configuration through `src/lib/env.ts`.
//
// This module and `src/lib/env.ts` are the only files allowed to touch
// `process.env` directly; both are listed in the ESLint rule's ignore list and
// in tests/no-stray-env.test.mjs. It is deliberately separate from env.ts so
// that the configuration module stays free of `node:*` imports and can be
// imported from anywhere, including client components that only need
// `clientEnv`.
import { existsSync, readFileSync } from "node:fs";

/**
 * Minimal `.env` loader. Never logs values, never overrides a variable that is
 * already set (a real environment always wins), and returns whether anything
 * was applied.
 */
export function loadDotEnvIntoProcess(envPath: string): boolean {
  if (!existsSync(envPath)) return false;
  let applied = 0;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    const value = trimmed
      .slice(index + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!key || key in process.env) continue;
    process.env[key] = value;
    applied += 1;
  }
  return applied > 0;
}
