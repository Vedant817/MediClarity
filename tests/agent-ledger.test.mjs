// T0.1 acceptance test: the agent ledger covers every playbook task exactly once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const checker = join(root, "scripts", "agent", "check-ledger.mjs");

function runChecker(playbook, progress) {
  return execFileSync(process.execPath, [checker, "--playbook", playbook, "--progress", progress], {
    encoding: "utf8",
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test("check-ledger: every playbook task ID appears exactly once in PROGRESS.md", () => {
  const stdout = runChecker(
    join(root, "MEDICLARITY_BUILD_PLAYBOOK.md"),
    join(root, "docs", "agent", "PROGRESS.md"),
  );
  assert.match(stdout, /OK: ledger matches the playbook — \d+ tasks/);
});

test("check-ledger: detects a playbook task missing from the ledger", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ledger-check-"));
  try {
    const playbook = join(scratch, "playbook.md");
    const progress = join(scratch, "progress.md");
    writeFileSync(playbook, "## 8. Phases\n\n**T0.1 First task**\n**T0.2 Second task**\n");
    // Ledger deliberately omits T0.2.
    writeFileSync(
      progress,
      "| ID | Title | Status |\n|---|---|---|\n| T0.1 | First task | TODO |\n",
    );
    assert.throws(
      () => runChecker(playbook, progress),
      (err) => err.status === 1 && /T0\.2/.test(err.stderr),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-ledger: detects a duplicate ledger row", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ledger-check-"));
  try {
    const playbook = join(scratch, "playbook.md");
    const progress = join(scratch, "progress.md");
    writeFileSync(playbook, "## 8. Phases\n\n**T0.1 Only task**\n");
    writeFileSync(progress, "| T0.1 | Only task | TODO |\n| T0.1 | Only task | TODO |\n");
    assert.throws(
      () => runChecker(playbook, progress),
      (err) => err.status === 1 && /more than once/.test(err.stderr),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-ledger: detects a ledger row with no playbook task", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ledger-check-"));
  try {
    const playbook = join(scratch, "playbook.md");
    const progress = join(scratch, "progress.md");
    writeFileSync(playbook, "## 8. Phases\n\n**T0.1 Only task**\n");
    writeFileSync(progress, "| T0.1 | Only task | TODO |\n| T0.99 | Ghost task | TODO |\n");
    assert.throws(
      () => runChecker(playbook, progress),
      (err) => err.status === 1 && /no playbook task/.test(err.stderr),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-ledger: row IDs are detected with leading empty cells, dependencies ignored", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ledger-check-"));
  try {
    const playbook = join(scratch, "playbook.md");
    const progress = join(scratch, "progress.md");
    writeFileSync(playbook, "## 8. Phases\n\n**T0.1 First task**\n**T0.2 Second task**\n");
    // Row IDs sit in the second cell; a later cell mentions T0.1 as a dependency.
    writeFileSync(
      progress,
      "| ID | Title | Status | Depends |\n|---|---|---|---|\n|  | T0.1 | First task | TODO | – |\n|  | T0.2 | Second task | TODO | T0.1 |\n",
    );
    const stdout = runChecker(playbook, progress);
    assert.match(stdout, /OK: ledger matches the playbook — 2 tasks/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-ledger: bold IDs outside the phase section do not become requirements", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ledger-check-"));
  try {
    const playbook = join(scratch, "playbook.md");
    const progress = join(scratch, "progress.md");
    writeFileSync(
      playbook,
      "## 1. Rules\n\nSee **T9.9** for the cost model.\n\n## 8. Phases\n\n**T0.1 First task**\n",
    );
    writeFileSync(progress, "| T0.1 | First task | TODO |\n");
    const stdout = runChecker(playbook, progress);
    assert.match(stdout, /OK: ledger matches the playbook — 1 task/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-ledger: a DONE row with an empty Verifiers cell fails", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ledger-check-"));
  try {
    const playbook = join(scratch, "playbook.md");
    const progress = join(scratch, "progress.md");
    writeFileSync(playbook, "## 8. Phases\n\n**T0.1 Only task**\n");
    // Full 9-column shape: ID, Title, Status, Depends, Branch, Commits, ADRs, Verifiers, Notes.
    writeFileSync(progress, "| T0.1 | Only task | DONE | – | main | abc | |  | notes |\n");
    assert.throws(
      () => runChecker(playbook, progress),
      (err) => err.status === 1 && /empty Verifiers cell: T0\.1/.test(err.stderr),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-ledger: a DONE row with a Verifiers cell passes", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ledger-check-"));
  try {
    const playbook = join(scratch, "playbook.md");
    const progress = join(scratch, "progress.md");
    writeFileSync(playbook, "## 8. Phases\n\n**T0.1 Only task**\n");
    writeFileSync(
      progress,
      "| T0.1 | Only task | DONE | – | main | abc | | T:PASS (cmd output 2026-12-11) | notes |\n",
    );
    const stdout = runChecker(playbook, progress);
    assert.match(stdout, /OK: ledger matches the playbook — 1 task/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
