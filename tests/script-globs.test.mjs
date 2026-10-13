// T0.9 — a test command that silently runs nothing must not look green.
//
// Node's test runner treats a glob that matches no files as a successful run of
// zero tests, and `--experimental-test-coverage` then reports 100% across the
// board. A renamed test file would therefore turn the coverage job green while
// measuring nothing. These tests pin each script's glob to real files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** Every `dir/*.ext` glob used by a test script, expanded against the disk. */
function expandGlob(pattern) {
  // Only the simple `dir/*.ext` form the scripts actually use is supported;
  // anything more complex must fail this test rather than pass unchecked.
  const match = pattern.match(/^(.*)\/\*(\.[A-Za-z0-9.]+)$/);
  assert.ok(match, `unsupported glob shape in a test script: ${pattern}`);
  const [, directory, extension] = match;
  return readdirSync(join(root, directory)).filter((file) => file.endsWith(extension));
}

test("every test script's glob matches at least one file", () => {
  for (const [name, command] of Object.entries(pkg.scripts)) {
    if (!/--test\b/.test(command ?? "")) continue;
    // Any `dir/*…` token in the command is treated as a glob, whatever its
    // extension. A broken pattern must fail this test, not be skipped because
    // it no longer looks like the shape we expected.
    const globs = [...command.matchAll(/(?:^|\s)([\w./-]+\/\*[^\s"']*)/g)].map((m) => m[1]);
    assert.ok(globs.length > 0, `${name} runs --test but names no file glob: ${command}`);
    for (const glob of globs) {
      const files = expandGlob(glob);
      assert.ok(
        files.length > 0,
        `${name} matches no files with '${glob}'; it would run zero tests and report 100% coverage`,
      );
    }
  }
});

test("the coverage script measures the same files the unit suite runs", () => {
  // Coverage that measures a different file set than the tests would report a
  // number nobody is relying on.
  const unit = expandGlob("tests/*.test.mjs");
  const coverageScript = pkg.scripts.coverage;
  for (const file of unit) {
    assert.ok(
      coverageScript.includes("tests/*.test.mjs"),
      `coverage must include tests/*.test.mjs to measure ${file}`,
    );
  }
});

test("the coverage script also runs the safety tests outside tests/", () => {
  // tests/e2e/bypass-safety.test.mjs is the only thing standing between the
  // e2e bypass and a production bundle; it must be measured by `coverage`.
  assert.match(pkg.scripts.coverage, /tests\/e2e\/\*\.test\.mjs/);
});

test("integration tests are not silently folded into the unit glob", () => {
  // tests/integration/*.test.mjs needs a module loader and a real mongod, so it
  // has its own command. If the unit glob ever widened to include it, `npm test`
  // would start downloading a database binary.
  assert.doesNotMatch(pkg.scripts.test, /integration/);
  assert.match(pkg.scripts["test:integration"], /tests\/integration\/\*\.test\.mjs/);
});
