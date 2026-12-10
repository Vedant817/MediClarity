import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packageBinary, runHook } from "../scripts/agent/git-hooks.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Husky injects these when the suite itself runs from inside a hook, and the
// disposable repos below must behave exactly as they do in a plain shell. Clear
// them so the result of `npm test` never depends on how it was invoked.
for (const name of ["HUSKY", "HUSKY_GIT_PARAMS", "HUSKY_GIT_PARAMS_EXPERIMENTAL"]) {
  delete process.env[name];
}

function harness(resultFor = () => ({ status: 0 })) {
  const calls = [];
  const warnings = [];
  return {
    calls,
    warnings,
    options: {
      env: {},
      execute(command, args, options) {
        calls.push({ command, args, options });
        return resultFor(command, args, calls.length);
      },
      binary: (name) => `/installed/${name}/cli.js`,
      npm: () => "/installed/npm/npm-cli.js",
      warn: (message) => warnings.push(message),
    },
  };
}

test("pre-commit scans staged secrets with redaction before formatting and gates", () => {
  const h = harness();
  runHook("pre-commit", [], h.options);
  assert.deepEqual(
    h.calls.map(({ args }) => args),
    [
      ["protect", "--staged", "--redact", "--verbose", "--no-banner"],
      ["/installed/lint-staged/cli.js", "--concurrent", "false"],
      ["/installed/npm/npm-cli.js", "run", "typecheck"],
      ["/installed/npm/npm-cli.js", "test"],
    ],
  );
  assert.ok(h.calls.every(({ options }) => options.shell === false));
});

test("secret detection, signals, and execution errors block all later pre-commit work", () => {
  for (const failure of [
    { status: 1 },
    { status: null, signal: "SIGTERM" },
    { error: { code: "EACCES" } },
  ]) {
    const h = harness(() => failure);
    assert.throws(() => runHook("pre-commit", [], h.options), /gitleaks failed/);
    assert.equal(h.calls.length, 1);
    assert.equal(h.warnings.length, 0);
  }
});

test("only a missing local scanner warns and skips; CI fails closed", () => {
  const h = harness((command) =>
    command === "gitleaks" ? { error: { code: "ENOENT" } } : { status: 0 },
  );
  runHook("pre-commit", [], h.options);
  assert.equal(h.calls.length, 4);
  assert.match(h.warnings[0], /WARNING: GITLEAKS IS MISSING/);
  assert.match(h.warnings[0], /NOT scanned/);
  h.options.env = { CI: "true" };
  assert.throws(() => runHook("pre-commit", [], h.options), /gitleaks failed/);
});

test("every downstream gate fails closed without running later gates", () => {
  for (const failedStep of [2, 3, 4]) {
    const h = harness((command, args, step) => ({ status: step === failedStep ? 7 : 0 }));
    assert.throws(() => runHook("pre-commit", [], h.options), /hook blocked/);
    assert.equal(h.calls.length, failedStep);
  }
  const h = harness();
  h.options.binary = () => {
    throw new Error("Missing installed lint-staged");
  };
  assert.throws(() => runHook("pre-commit", [], h.options), /Missing installed/);
  assert.equal(h.calls.length, 1);
});

test("an installed scanner that cannot execute is never treated as absent", () => {
  const scratch = mkdtempSync(join(tmpdir(), "scanner-execution-"));
  try {
    writeFileSync(
      join(scratch, process.platform === "win32" ? "gitleaks.exe" : "gitleaks"),
      "inert file\n",
    );
    const h = harness(() => ({ error: { code: "ENOENT" } }));
    h.options.env = { PATH: scratch, PATHEXT: ".EXE" };
    assert.throws(() => runHook("pre-commit", [], h.options), /gitleaks failed/);
    assert.equal(h.calls.length, 1);
    assert.equal(h.warnings.length, 0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("pre-push builds and commit-msg preserves paths with spaces; invalid hooks reject", () => {
  const h = harness();
  runHook("pre-push", [], h.options);
  assert.deepEqual(h.calls[0].args, ["/installed/npm/npm-cli.js", "run", "build"]);
  runHook("commit-msg", ["message with spaces.txt"], h.options);
  assert.deepEqual(h.calls[1].args, [
    "/installed/@commitlint/cli/cli.js",
    "--edit",
    resolve("message with spaces.txt"),
  ]);
  assert.throws(() => runHook("commit-msg", [], h.options), /requires a message file/);
  assert.throws(() => runHook("unknown", [], h.options), /Unknown git hook/);
});

function scratchRepo(run, extraEnv = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "mediclarity hooks "));
  const baseEnv = {
    ...process.env,
    HUSKY: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(scratch, "empty-config"),
    ...extraEnv,
  };
  const git = (...args) => spawnSync("git", args, { cwd: scratch, encoding: "utf8", env: baseEnv });
  try {
    assert.equal(git("init", "--quiet").status, 0);
    // Never let a git call in this fixture resolve to the checkout that owns it.
    // `git config` writes would otherwise land in the caller's repository when
    // directory resolution leaks upward, which has already corrupted a local
    // .git/config once. Every later call therefore pins GIT_DIR/GIT_WORK_TREE.
    const gitDir = join(scratch, ".git");
    const resolved = git("rev-parse", "--absolute-git-dir");
    assert.equal(resolved.status, 0, `git init did not create a repo: ${resolved.stderr}`);
    assert.equal(resolve(resolved.stdout.trim()).toLowerCase(), resolve(gitDir).toLowerCase());
    const isolated = (...args) =>
      spawnSync("git", args, {
        cwd: scratch,
        encoding: "utf8",
        env: { ...baseEnv, GIT_DIR: gitDir, GIT_WORK_TREE: scratch },
      });
    assert.equal(isolated("config", "user.email", "hooks@example.invalid").status, 0);
    assert.equal(isolated("config", "user.name", "Hook test").status, 0);
    assert.equal(isolated("config", "core.hooksPath", ".test-hooks").status, 0);
    mkdirSync(join(scratch, ".test-hooks"));
    mkdirSync(join(scratch, "scripts", "agent"), { recursive: true });
    copyFileSync(
      join(root, "scripts", "agent", "git-hooks.mjs"),
      join(scratch, "scripts", "agent", "git-hooks.mjs"),
    );
    run(scratch, isolated);
  } finally {
    // Resolved target is exactly the directory returned by mkdtemp, never a checkout.
    rmSync(scratch, { recursive: true, force: true });
  }
}

const scannerProbe = spawnSync("gitleaks", ["version"], { stdio: "ignore" });
const scannerMissingLocally = scannerProbe.error?.code === "ENOENT" && !process.env.CI;

test(
  "actual Git pre-commit rejects a generated fake AWS pattern without exposing it",
  {
    skip: scannerMissingLocally
      ? "ADR-0006: local gitleaks absence allowed; CI requires this integration test"
      : false,
  },
  () => {
    assert.ifError(scannerProbe.error);
    assert.equal(scannerProbe.status, 0, "CI requires an executable gitleaks binary");
    scratchRepo((scratch, git) => {
      writeFileSync(
        join(scratch, ".test-hooks", "pre-commit"),
        `#!/bin/sh\n${readFileSync(join(root, ".husky", "pre-commit"), "utf8")}`,
        { mode: 0o755 },
      );
      // Generated inert test text only. Never store the complete pattern in source or output.
      const fake = ["AK", "IA", "Q7M2N3P4R6S2T3U5"].join("");
      writeFileSync(join(scratch, "synthetic.txt"), `aws_access_key_id = ${fake}\n`);
      assert.equal(git("add", "synthetic.txt").status, 0);
      const commit = git("commit", "-m", "test: reject synthetic scanner control");
      assert.notEqual(commit.status, 0);
      assert.match(commit.stderr, /gitleaks failed/);
      assert.ok(!(commit.stdout + commit.stderr).includes(fake));
      assert.notEqual(git("rev-parse", "--verify", "HEAD").status, 0);
    });
  },
);

test("actual Git commit-msg rejects non-conventional messages and accepts conventional ones", () => {
  scratchRepo(
    (scratch, git) => {
      symlinkSync(
        join(root, "node_modules"),
        join(scratch, "node_modules"),
        process.platform === "win32" ? "junction" : "dir",
      );
      mkdirSync(join(scratch, ".husky"));
      // Only the commit-msg wiring is under test here. The pre-commit hook has
      // its own actual-Git test below, and leaving it out keeps this test from
      // paying for gitleaks + lint-staged + npm startup twice per commit.
      for (const hook of ["commit-msg"]) {
        copyFileSync(join(root, ".husky", hook), join(scratch, ".husky", hook));
      }
      for (const config of ["commitlint.config.cjs", "lint-staged.config.mjs", ".gitleaks.toml"]) {
        copyFileSync(join(root, config), join(scratch, config));
      }
      // Only commit-msg wiring is under test here. Other gate failure paths are
      // tested independently; these fixture-only scripts avoid recursively running tests.
      writeFileSync(
        join(scratch, "package.json"),
        JSON.stringify({
          private: true,
          scripts: { typecheck: 'node -e "process.exit(0)"', test: 'node -e "process.exit(0)"' },
        }),
      );
      const activate = spawnSync(process.execPath, [packageBinary("husky", "husky", root)], {
        cwd: scratch,
        encoding: "utf8",
        env: { ...process.env, HUSKY: "1" },
      });
      assert.equal(activate.status, 0, "actual Husky installation failed");
      assert.equal(git("config", "--get", "core.hooksPath").stdout.trim(), ".husky/_");
      writeFileSync(join(scratch, "safe.txt"), "synthetic hook test\n");
      assert.equal(git("add", "safe.txt").status, 0);
      const rejected = git("commit", "-m", "not a conventional message");
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stdout + rejected.stderr, /subject-empty|type-empty/);
      assert.notEqual(git("rev-parse", "--verify", "HEAD").status, 0);
      const accepted = git(
        "commit",
        "-m",
        "test: verify conventional commit hook",
        "-m",
        "Refs: T0.5",
      );
      assert.equal(accepted.status, 0, accepted.stderr);
    },
    { HUSKY: "1" },
  );
});
