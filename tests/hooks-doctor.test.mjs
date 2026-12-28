// Verifier finding V-1: a linked worktree without .husky/_ runs no hook at all,
// and `git config --get core.hooksPath` still reports the configured path. These
// tests pin both halves of that detection.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const doctor = join(root, "scripts", "agent", "hooks-doctor.mjs");

function runDoctor(target, isolated = false) {
  const env = isolated
    ? {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(target, "empty-config"),
      }
    : process.env;
  return spawnSync(process.execPath, [doctor, target], { encoding: "utf8", env });
}

function scratchGit(scratch, ...args) {
  return spawnSync("git", args, {
    cwd: scratch,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_DIR: join(scratch, ".git"),
      GIT_WORK_TREE: scratch,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(scratch, "empty-config"),
    },
  });
}

test("hooks:doctor passes in a checkout whose hooks path exists", () => {
  const result = runDoctor(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /hooks:doctor OK/);
});

test("hooks:doctor fails when the configured hooks directory is missing", () => {
  const scratch = mkdtempSync(join(tmpdir(), "mediclarity doctor "));
  try {
    assert.equal(scratchGit(scratch, "init", "--quiet").status, 0);
    assert.equal(scratchGit(scratch, "config", "core.hooksPath", ".husky/_").status, 0);
    // Deliberately no .husky/_ here: this is the silent-bypass state.
    const result = runDoctor(scratch, true);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /hooks:doctor FAILED/);
    assert.match(result.stderr, /npm run prepare/);
    // The old check alone passes in exactly this state, which is why it is not enough.
    assert.equal(
      scratchGit(scratch, "config", "--get", "core.hooksPath").stdout.trim(),
      ".husky/_",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("hooks:doctor fails when core.hooksPath is unset", () => {
  const scratch = mkdtempSync(join(tmpdir(), "mediclarity doctor "));
  try {
    assert.equal(scratchGit(scratch, "init", "--quiet").status, 0);
    const result = runDoctor(scratch, true);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /core\.hooksPath is not set/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("hooks:doctor is wired as an npm script", () => {
  const pkg = JSON.parse(
    execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(require('fs').readFileSync('package.json','utf8'))"],
      {
        cwd: root,
        encoding: "utf8",
      },
    ),
  );
  assert.equal(pkg.scripts["hooks:doctor"], "node scripts/agent/hooks-doctor.mjs");
  // Production-only installs have no devDependencies; prepare must not break them.
  assert.equal(pkg.scripts.prepare, "husky || exit 0");
});
