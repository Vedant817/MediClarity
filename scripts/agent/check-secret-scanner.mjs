import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const config = join(root, ".gitleaks.toml");
const scratch = mkdtempSync(join(tmpdir(), "mc-scanner-control-"));
const dummy = "pk_test_Y2ktZHVtbXkuY2xlcmsuYWNjb3VudHMuZGV2JA";

function scan(path, expectedLeaks) {
  const report = join(scratch, "report.json");
  const result = spawnSync(
    "gitleaks",
    [
      "dir",
      path,
      "--config",
      config,
      "--redact",
      "--no-banner",
      "--exit-code",
      "23",
      "--report-path",
      report,
    ],
    { encoding: "utf8", timeout: 30_000 },
  );
  // Never print scanner output: only redacted metadata and counts are needed.
  assert.equal(result.error, undefined, "gitleaks must be installed and executable");
  assert.equal(
    result.status,
    expectedLeaks ? 23 : 0,
    "scanner control returned an unexpected status",
  );
  const findings = JSON.parse(readFileSync(report, "utf8"));
  assert.equal(
    findings.length,
    expectedLeaks,
    "scanner did not detect exactly the expected controls",
  );
}

try {
  for (const relative of ["ordinary.txt", ".env.example", ".github/workflows/ci.yml"]) {
    const dir = mkdtempSync(join(scratch, "negative-"));
    const file = join(dir, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${dummy}\nAPI_KEY=${randomBytes(32).toString("hex")}\n`,
    );
    scan(dir, 1);
    console.log(`PASS: secret-shaped control rejected in ${relative}`);
  }
  const dir = join(scratch, "positive");
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".env.example"), readFileSync(join(root, ".env.example")));
  writeFileSync(
    join(dir, ".github/workflows/ci.yml"),
    readFileSync(join(root, ".github/workflows/ci.yml")),
  );
  scan(dir, 0);
  console.log("PASS: committed example and dummy CI values accepted");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
