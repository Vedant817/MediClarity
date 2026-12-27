// Incremental local test runner (ADR-0042, inspired by Blood's incremental test skipping).
// Maps changed files in git (staged + unstaged + untracked) to impacted tests/*.test.mjs
// and tests/security/*.test.mjs via direct import graph + basename matching.
// Full `npm test` remains mandatory in pre-commit hooks and CI.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const FULL_RUN_TRIGGERS = new Set([
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "eslint.config.mjs",
  "next.config.ts",
]);

function collectTests() {
  const files = [];
  for (const dir of ["tests", "tests/security"]) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".test.mjs")) {
        files.push(join(dir, entry.name).replaceAll("\\", "/"));
      }
    }
  }
  return files.sort();
}

function changedFilesFromGit() {
  const out = new Set();
  const baseArg = process.argv.find((a) => a.startsWith("--base="));
  const commands = baseArg
    ? [["diff", "--name-only", `${baseArg.slice(7)}...HEAD`]]
    : [
        ["diff", "--name-only", "HEAD"],
        ["diff", "--name-only", "--cached"],
        ["ls-files", "--others", "--exclude-standard"],
      ];
  for (const args of commands) {
    try {
      const stdout = execFileSync("git", args, { encoding: "utf8" });
      for (const line of stdout.split(/\r?\n/)) {
        const clean = line.trim().replaceAll("\\", "/");
        if (clean) out.add(clean);
      }
    } catch {
      // Ignore empty HEAD / invalid base fallback handled below.
    }
  }
  return [...out];
}

function resolveImpactedTests(changed, allTests) {
  if (changed.some((f) => FULL_RUN_TRIGGERS.has(f))) {
    return { mode: "full", tests: allTests, reason: "shared config changed" };
  }
  const selected = new Set();
  const stems = changed
    .filter((f) => f.startsWith("src/") || f.startsWith("scripts/"))
    .map((f) => basename(f).replace(/\.[^.]+$/, ""))
    .filter((s) => s.length >= 3 && s !== "index" && s !== "route" && s !== "page");

  for (const f of changed) {
    if (allTests.includes(f)) selected.add(f);
  }
  const testContents = new Map(allTests.map((t) => [t, readFileSync(t, "utf8")]));
  for (const t of allTests) {
    const content = testContents.get(t) ?? "";
    for (const f of changed) {
      if (!f.startsWith("src/") && !f.startsWith("scripts/")) continue;
      const noExt = f.replace(/\.[^.]+$/, "");
      if (content.includes(f) || content.includes(noExt)) {
        selected.add(t);
        break;
      }
    }
    if (!selected.has(t)) {
      for (const stem of stems) {
        if (content.includes(`/${stem}.`) || content.includes(`/${stem}"`) || t.includes(stem)) {
          selected.add(t);
          break;
        }
      }
    }
  }

  // Always include lightweight policy gates when routes or env change.
  if (
    changed.some((f) => f.startsWith("src/app/api/")) &&
    allTests.includes("tests/identity-safety.test.mjs")
  ) {
    selected.add("tests/identity-safety.test.mjs");
  }
  if (
    changed.some((f) => f.startsWith("src/")) &&
    allTests.includes("tests/no-stray-env.test.mjs")
  ) {
    selected.add("tests/no-stray-env.test.mjs");
  }

  return {
    mode: "incremental",
    tests: [...selected].sort(),
    reason: `${changed.length} changed file(s)`,
  };
}

const allTests = collectTests();
const changed = changedFilesFromGit();
if (changed.length === 0) {
  console.log("test:changed — no local changes detected; skipping.");
  process.exit(0);
}

const plan = resolveImpactedTests(changed, allTests);
if (plan.tests.length === 0) {
  console.log(`test:changed — no mapped tests for ${changed.length} changed file(s); skipping.`);
  process.exit(0);
}

console.log(
  `test:changed (${plan.mode}: ${plan.reason}) — running ${plan.tests.length}/${allTests.length} test file(s).`,
);
const dryRun = process.argv.includes("--dry-run");
if (dryRun) {
  for (const t of plan.tests) console.log(`  - ${t}`);
  process.exit(0);
}

execFileSync(
  process.execPath,
  ["--experimental-strip-types", "--test", ...plan.tests.map((t) => resolve(t))],
  { stdio: "inherit" },
);
