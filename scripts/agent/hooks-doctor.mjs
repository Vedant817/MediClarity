// T0.5 follow-up (verifier finding V-1): a linked worktree that never ran an
// install has no `.husky/_`, and Git then runs no hook at all — silently.
// `git config --get core.hooksPath` still reports `.husky/_` in that broken
// state, so the config check alone is a false negative. This doctor verifies
// that the directory the configured hooks path points at actually exists.
//
// Usage: npm run hooks:doctor [directory]   (exit 0 when hooks are active, 1 otherwise)
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".."));

const configured = spawnSync("git", ["config", "--get", "core.hooksPath"], {
  cwd: root,
  encoding: "utf8",
});

if (configured.status !== 0 || !configured.stdout.trim()) {
  console.error(
    "hooks:doctor FAILED — core.hooksPath is not set, so no hook will run.\n" +
      "Fix: run `npm run prepare` in this checkout (husky installs .husky/_).",
  );
  process.exit(1);
}

const hooksPath = configured.stdout.trim();
const resolved = isAbsolute(hooksPath) ? hooksPath : join(root, hooksPath);

if (!existsSync(resolved)) {
  console.error(
    `hooks:doctor FAILED — core.hooksPath points at ${hooksPath}, but ` +
      `${relative(root, resolved) || resolved} does not exist in this checkout.\n` +
      "Git runs no hook at all in this state, so commits are un-gated.\n" +
      "Fix: run `npm run prepare` (or `npm ci --legacy-peer-deps`) once in this " +
      "checkout or worktree, then re-run `npm run hooks:doctor`.\n" +
      "This matters most for linked worktrees (`git worktree add`), which do not " +
      "inherit .husky/_ from the main checkout.",
  );
  process.exit(1);
}

console.log(`hooks:doctor OK — hooks are active via ${hooksPath}`);
