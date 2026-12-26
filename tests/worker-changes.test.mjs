import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workerChanges } from "../scripts/agent/worker-changes.mjs";

test("worker change detection handles Unicode, spaces, workflow changes, unknown bases, and errors", () => {
  const scratch = mkdtempSync(join(tmpdir(), "mc-worker-changes-"));
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        ![
          "GIT_DIR",
          "GIT_WORK_TREE",
          "GIT_INDEX_FILE",
          "GIT_COMMON_DIR",
          "GIT_PREFIX",
          "GIT_OBJECT_DIRECTORY",
          "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ].includes(key),
    ),
  );
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd: scratch,
      encoding: "utf8",
      env: cleanEnv,
    });
    assert.equal(result.status, 0, "scratch git operation failed");
    return result.stdout.trim();
  };
  const commit = (file) => {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    writeFileSync(join(scratch, file), "synthetic workflow control\n");
    git("add", "--", file);
    git(
      "-c",
      "user.name=Workflow test",
      "-c",
      "user.email=workflow@example.invalid",
      "commit",
      "-qm",
      "test: workflow control",
    );
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "--quiet");
    const base = commit("base.txt");
    const webOnly = commit("README.md");
    assert.equal(workerChanges(base, webOnly, scratch), false);
    for (const file of [
      "cloudflare/voice-agent/हिन्दी.ts",
      "cloudflare/voice-agent/path with spaces.ts",
      ".github/workflows/voice.yml",
      ".github/workflows/ci.yml",
    ]) {
      const before = git("rev-parse", "HEAD");
      const after = commit(file);
      assert.equal(workerChanges(before, after, scratch), true, file);
    }
    assert.equal(workerChanges("", webOnly, scratch), true);
    assert.equal(workerChanges("0".repeat(40), webOnly, scratch), true);
    assert.throws(() => workerChanges(base, "missing-head", scratch), /fail closed/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
