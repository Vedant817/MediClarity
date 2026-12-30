// P1 T1.3 — the eval runner is part of the gate, not a side script.
//
// A golden set that nobody runs is documentation. This test executes the runner
// exactly as CI would (`npm run eval`) and fails the suite when a gate fails, so
// a regression in normalization or in the coding rules cannot merge while the
// JSON report sits unread.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const runner = spawnSync(
  process.execPath,
  ["--experimental-strip-types", "eval/runner/extract-eval.mjs"],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);

test("the eval runner runs and its gates pass", () => {
  assert.equal(
    runner.status,
    0,
    `runner exited ${runner.status}\n${runner.stdout?.slice(-2000)}\n${runner.stderr?.slice(-2000)}`,
  );
});

test("the eval report is machine-readable and covers the dataset", () => {
  const start = runner.stdout.indexOf("{");
  assert.ok(start >= 0, "runner did not print a JSON report");
  const report = JSON.parse(runner.stdout.slice(start));

  assert.equal(report.verdict, "PASS");
  assert.equal(report.stages.extraction.startsWith("not run"), true);
  assert.ok(report.aggregate.reports_total >= 7, "dataset should keep growing");
  assert.equal(report.aggregate.total_dropped, 0);
  assert.equal(report.aggregate.flag_accuracy, 1);
  assert.equal(report.aggregate.coding_accuracy, 1);
  assert.equal(report.aggregate.stale_gaps, 0);
  for (const value of Object.values(report.gates)) assert.equal(value, true);
});

test("normalization predictions have a stable digest across independent runs", () => {
  const repeat = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "eval/runner/extract-eval.mjs"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(repeat.status, 0);
  const digest = (run) =>
    JSON.parse(run.stdout.slice(run.stdout.indexOf("{"))).normalization_predictions_sha256;
  assert.match(digest(runner), /^[a-f0-9]{64}$/);
  assert.equal(digest(repeat), digest(runner));
});

test("no lab is coded outside the curated table", () => {
  const start = runner.stdout.indexOf("{");
  const report = JSON.parse(runner.stdout.slice(start));
  // The runner asserts this per entry; this is the run-level restatement.
  assert.equal(report.gates.coding_accuracy_100pct, true);
  assert.ok(report.aggregate.total_local_coded > 0, "uncoded analytes must get local codes");
  assert.ok(report.aggregate.total_coded > 0, "curated analytes must get standard codes");
});

test("held-out split never silently falls back to dev", () => {
  const held = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "eval/runner/extract-eval.mjs", "--split", "heldout"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const start = held.stdout.indexOf("{");
  assert.ok(start >= 0, "heldout run did not print a JSON report");
  const report = JSON.parse(held.stdout.slice(start));
  assert.equal(report.split, "heldout");
  assert.ok(["NO_HELDOUT", "PASS", "FAIL on some gates"].includes(report.verdict));
  if (report.verdict === "NO_HELDOUT") {
    assert.equal(held.status, 1, "unpopulated held-out must fail loudly, not pass as dev");
  } else {
    assert.equal(held.status, report.verdict === "PASS" ? 0 : 2);
  }
});

test("documented recognition gaps stay visible instead of turning green", () => {
  const start = runner.stdout.indexOf("{");
  const report = JSON.parse(runner.stdout.slice(start));
  // Open gaps are reported, and every one of them carries a reason.
  assert.equal(report.aggregate.known_gaps, report.known_gaps.length);
  for (const gap of report.known_gaps) {
    assert.ok(gap.gap.length > 20, `gap for ${gap.test} needs a reason`);
    assert.ok(gap.issues.length > 0, `gap for ${gap.test} must state what differs`);
  }
});

test("the frozen dev snapshot matches the dataset on disk", async () => {
  const { readFileSync } = await import("node:fs");
  const frozen = JSON.parse(readFileSync("eval/dataset/FROZEN.json", "utf8"));
  const ground = JSON.parse(readFileSync("eval/dataset/ground-truth.json", "utf8"));
  const reports = Object.keys(ground.reports);
  const rows = reports.reduce((n, id) => n + ground.reports[id].length, 0);
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.split, "dev");
  assert.equal(frozen.reports, reports.length, "FROZEN.json report count drifted from dataset");
  assert.equal(frozen.rows, rows, "FROZEN.json row count drifted from dataset");
});
