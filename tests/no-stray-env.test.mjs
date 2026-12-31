// T0.6 — no stray `process.env` reads outside the single configuration module.
// ESLint covers src/ and scripts/; this test covers the whole repository,
// including files ESLint does not lint.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "out",
  "coverage",
  ".local-fixtures", // gitignored local scratch written by scripts/agent probes
  ".vercel",
  "mc-wt",
  "dist",
  "build",
  "mobile", // separate Expo project (ADR-0047): EXPO_PUBLIC_* reads are its config surface
  "output", // gitignored Framer-export scratch (design reference artifacts, not application code)
]);
const SOURCE_EXT = new Set([".ts", ".tsx", ".mjs", ".js", ".cjs"]);

// process.env is allowed only where configuration is defined, where a
// framework-provided switch must be read before configuration exists, and in
// tests, which deliberately construct and mutate environments. The guard is
// about application code (src/) reaching around the validated module.
const ALLOWED = new Set([
  "src/lib/env.ts", // the single configuration module
  "src/lib/dotenv.ts", // the .env bootstrap that populates process.env
  "src/instrumentation.ts", // Next.js NEXT_RUNTIME switch, before config loads
  "eslint.config.mjs", // the rule text itself mentions process.env
  "scripts/agent/worker-changes.mjs", // GitHub Actions plumbing, not app config
  // Builds synthetic environments to prove the production boot gate refuses to
  // start; it never reads the ambient configuration of this machine.
  "scripts/agent/verify-boot-gate.mjs",
  "scripts/agent/git-hooks.mjs",
  "playwright.config.ts",
  "scripts/agent/hooks-doctor.mjs",
]);

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (SOURCE_EXT.has(entry.name.slice(entry.name.lastIndexOf(".")))) yield full;
  }
}

test("no process.env reads in application code outside the configuration module", () => {
  const offenders = [];
  for (const file of walk(root)) {
    const rel = relative(root, file).split("\\").join("/");
    if (ALLOWED.has(rel)) continue;
    // Tests construct environments on purpose; the guard targets src/ and scripts/.
    if (rel.startsWith("tests/")) continue;
    const text = readFileSync(file, "utf8");
    if (text.includes("process.env")) offenders.push(rel);
  }
  assert.deepEqual(
    offenders,
    [],
    `read configuration through serverEnv/clientEnv instead of process.env in: ${offenders.join(", ")}`,
  );
});

test("the ESLint rule exists so the rule is enforced before review", () => {
  const config = readFileSync(join(root, "eslint.config.mjs"), "utf8");
  assert.match(config, /process\\?\.env/);
  assert.match(config, /no-restricted-syntax/);
});

test("every environment variable in .env.example is validated by the schema", () => {
  const schema = readFileSync(join(root, "src", "lib", "env.ts"), "utf8");
  const example = readFileSync(join(root, ".env.example"), "utf8");
  const missing = example
    .split(/\r?\n/)
    .map((line) => line.match(/^([A-Z_][A-Z_0-9]*)=/)?.[1])
    .filter(Boolean)
    .filter((key) => !schema.includes(`${key}:`));
  assert.deepEqual(missing, [], `variables missing from src/lib/env.ts: ${missing.join(", ")}`);
});
