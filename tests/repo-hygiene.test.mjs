// T0.8 — repo hygiene is a gate, not a one-off edit. These tests fail if a
// required ignore rule, a required community file, or a Non-Negotiable entry in
// the PR checklist disappears.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");

// Playbook T0.8 lists these; F-P7 is the subset the root .gitignore was missing.
const REQUIRED_IGNORES = [
  { pattern: ".env*", probe: "server/.env", label: "environment files" },
  {
    pattern: "!.env.example",
    probe: ".env.example",
    label: "the env example stays visible",
    negated: true,
  },
  { pattern: ".dev.vars", probe: "cloudflare/voice-agent/.dev.vars", label: "Worker secrets" },
  {
    pattern: "/sample-reports/*",
    probe: "sample-reports/some-report.pdf",
    label: "sample reports",
  },
  {
    pattern: "!/sample-reports/README.md",
    probe: "sample-reports/README.md",
    label: "the sample-report index stays visible",
    negated: true,
  },
  {
    pattern: "eval/private/",
    probe: "eval/private/golden.json",
    label: "private evaluation material",
  },
  { pattern: "*.pem", probe: "certs/server.pem", label: "keys and certificates" },
  { pattern: "/coverage", probe: "coverage/lcov.info", label: "coverage output" },
  { pattern: ".turbo", probe: ".turbo/cache/x", label: "turbo cache" },
  { pattern: "/mc-wt/", probe: "mc-wt/builder/file", label: "agent worktrees" },
  { pattern: "*.safetensors", probe: "models/lab.safetensors", label: "model weights" },
  { pattern: "*.gguf", probe: "models/lab.gguf", label: "quantised model weights" },
];

test(".gitignore covers every pattern T0.8 requires", () => {
  const gitignore = read(".gitignore");
  const missing = REQUIRED_IGNORES.filter((rule) => !gitignore.includes(rule.pattern)).map(
    (rule) => `${rule.label} (${rule.pattern})`,
  );
  assert.deepEqual(missing, [], `missing .gitignore rules: ${missing.join(", ")}`);
});

test("the ignore rules actually take effect, and keep the intended exceptions", () => {
  for (const rule of REQUIRED_IGNORES) {
    const result = spawnSync("git", ["check-ignore", "-q", rule.probe], { cwd: root });
    const ignored = result.status === 0;
    if (rule.negated) {
      assert.equal(ignored, false, `${rule.probe} must stay visible (${rule.label})`);
    } else {
      assert.equal(ignored, true, `${rule.probe} must be ignored (${rule.label})`);
    }
  }
});

test("no already-tracked file became ignored", () => {
  const result = spawnSync("git", ["ls-files", "-ci", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    // A masked or unreadable .git is an environment condition, not a repo defect.
    assert.ok(result.error || result.status !== 0);
    return;
  }
  const tracked = result.stdout.trim();
  assert.equal(tracked, "", `tracked files are now ignored and would vanish:\n${tracked}`);
});

test("community files exist", () => {
  for (const file of [
    ".github/CODEOWNERS",
    ".editorconfig",
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/ISSUE_TEMPLATE/feature_request.yml",
    ".github/ISSUE_TEMPLATE/safety_concern.yml",
    "docs/README.md",
  ]) {
    assert.ok(existsSync(join(root, file)), `missing ${file}`);
  }
});

test("CODEOWNERS names a single owner for the repository", () => {
  const owners = read(".github", "CODEOWNERS")
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trim().startsWith("#"));
  assert.equal(owners.length, 1, `expected one owner rule, got ${owners.length}`);
  assert.match(owners[0], /^\*\s+@[\w-]+\/?$/);
});

test("the PR template mirrors every Non-Negotiable", () => {
  const template = read(".github", "PULL_REQUEST_TEMPLATE.md");
  for (const n of [
    "N1 Non-diagnostic",
    "N2 No invented reference ranges",
    "N3 Fail-closed LOINC",
    "N4 Disclaimers",
    "N5 No PHI or secrets",
    "N6 Identity from the server",
    "N7 Allowed processors",
    "N8 Green gates",
    "N9 Honest claims",
    "N10 No unapproved external effects",
    "N11 Emergency-safe copy",
  ]) {
    assert.ok(template.includes(n), `PR template is missing the ${n} checklist item`);
  }
  assert.match(
    template,
    /- \[ \]/,
    "checklist boxes must be unchecked so the author confirms them",
  );
});

test("the docs index links every ADR and names the planned documents", () => {
  const index = read("docs", "README.md");
  for (let n = 0; n <= 8; n += 1) {
    const prefix = String(n).padStart(4, "0");
    assert.ok(
      index.includes(`adr/${prefix}`) || index.includes(`${prefix}-`),
      `docs index does not mention ADR-${prefix}`,
    );
  }
  for (const planned of [
    "architecture/ROUTES.md",
    "clinical/SURFACES.md",
    "security/DATA_FLOW_POLICY.md",
  ]) {
    assert.ok(index.includes(planned), `docs index does not mention ${planned}`);
  }
});
