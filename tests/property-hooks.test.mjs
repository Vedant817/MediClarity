// Exhaustive bounded model check for the git hook runner (fix(hooks) rounds):
// for every combination of failing gates, pre-commit stops at the first failure
// and never runs a later gate.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { runHook } from "../scripts/agent/git-hooks.mjs";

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

const GATES = 4; // gitleaks, lint-staged, typecheck, test

test("all 16 failure combinations stop at the first failing gate", () => {
  for (let mask = 0; mask < 2 ** GATES; mask += 1) {
    const h = harness((_command, _args, callIndex) =>
      (mask >> (callIndex - 1)) & 1 ? { status: 1 } : { status: 0 },
    );
    if (mask === 0) {
      runHook("pre-commit", [], h.options);
      assert.equal(h.calls.length, GATES, "every gate runs when none fails");
      continue;
    }
    let firstFailure = 0;
    while (((mask >> firstFailure) & 1) === 0) firstFailure += 1;
    assert.throws(
      () => runHook("pre-commit", [], h.options),
      /hook blocked|failed/,
      `mask ${mask}`,
    );
    assert.equal(h.calls.length, firstFailure + 1, `mask ${mask}`);
    assert.deepEqual(
      h.calls.map(({ args }) => args[0] ?? args.join(" ")),
      [
        "protect",
        "/installed/lint-staged/cli.js",
        "/installed/npm/npm-cli.js",
        "/installed/npm/npm-cli.js",
      ].slice(0, firstFailure + 1),
      `mask ${mask}: only the gates up to the failure ran`,
    );
  }
});

test("no failure shape ever lets a later gate run", () => {
  const shapes = fc.constantFrom(
    { status: 1 },
    { status: null, signal: "SIGTERM" },
    { error: { code: "EACCES" } },
  );
  fc.assert(
    fc.property(fc.integer({ min: 1, max: GATES }), shapes, (failingGate, shape) => {
      const h = harness((_command, _args, callIndex) =>
        callIndex === failingGate ? shape : { status: 0 },
      );
      assert.throws(() => runHook("pre-commit", [], h.options));
      assert.equal(h.calls.length, failingGate);
    }),
    { numRuns: 30 },
  );
});
