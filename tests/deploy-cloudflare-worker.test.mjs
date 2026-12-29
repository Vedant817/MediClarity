import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  computeWorkerHash,
  findMissingSecrets,
  isAlreadyDeployed,
  latestDeployedGitSha,
  latestDeployedVersionId,
  latestDeployedWorkerHash,
} from "../scripts/ops/deploy-cloudflare-worker.mjs";

function makeTempWorker() {
  const dir = mkdtempSync(join(tmpdir(), "mc-worker-hash-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "wrangler.jsonc"), '{"name":"w"}\n');
  writeFileSync(join(dir, "package.json"), '{"name":"w"}\n');
  writeFileSync(join(dir, "src", "server.ts"), "export default { fetch() {} };\n");
  writeFileSync(join(dir, "test", "a.test.ts"), "test('ignore me', () => {});\n");
  return dir;
}

test("computeWorkerHash is deterministic, normalizes CRLF, and ignores tests", () => {
  const dir = makeTempWorker();
  try {
    const h1 = computeWorkerHash(dir);
    assert.match(h1, /^[a-f0-9]{12}$/);

    // CRLF vs LF produces the same hash across Windows and Linux CI.
    writeFileSync(join(dir, "src", "server.ts"), "export default { fetch() {} };\r\n");
    assert.equal(computeWorkerHash(dir), h1);

    // Test-only edits do not change the deployed runtime fingerprint.
    writeFileSync(join(dir, "test", "a.test.ts"), "test('changed', () => {});\n");
    assert.equal(computeWorkerHash(dir), h1);

    // Source edits change the fingerprint.
    writeFileSync(join(dir, "src", "server.ts"), "export default { fetch() { return 1; } };\n");
    assert.notEqual(computeWorkerHash(dir), h1);

    // wrangler.jsonc edits change the fingerprint.
    const h2 = computeWorkerHash(dir);
    writeFileSync(join(dir, "wrangler.jsonc"), '{"name":"w","compatibility_date":"2026-10-01"}\n');
    assert.notEqual(computeWorkerHash(dir), h2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("latestDeployedWorkerHash and isAlreadyDeployed parse wrangler deployment annotations", () => {
  const sample = [
    {
      versions: [{ version_id: "ver-111" }],
      annotations: { "workers/message": "mc-sha:abc1234 mc-worker-hash:0123456789ab" },
    },
    {
      versions: [{ version_id: "ver-222" }],
      annotations: { "workers/triggered_by": "secret" },
    },
  ];
  assert.equal(latestDeployedWorkerHash(sample), "0123456789ab");
  assert.equal(latestDeployedGitSha(sample), "abc1234");
  assert.equal(latestDeployedVersionId(sample), "ver-222");
  assert.equal(isAlreadyDeployed("0123456789ab", sample), true);
  assert.equal(isAlreadyDeployed("fedcba987654", sample), false);
  assert.equal(latestDeployedWorkerHash("not-json"), null);
  assert.equal(isAlreadyDeployed("0123456789ab", []), false);

  // Manual deploy or rollback without a marker must NOT be masked by an older release.
  const manualAfter = [
    ...sample,
    {
      versions: [{ version_id: "ver-333" }],
      annotations: { "workers/triggered_by": "rollback" },
    },
  ];
  assert.equal(latestDeployedWorkerHash(manualAfter), null);
  assert.equal(latestDeployedGitSha(manualAfter), null);
  assert.equal(latestDeployedVersionId(manualAfter), "ver-333");
  assert.equal(isAlreadyDeployed("0123456789ab", manualAfter), false);
});

test("deploy-cloudflare-worker avoids shell splitting, fails closed on secrets, and rolls back on health failure", () => {
  const script = readFileSync(
    new URL("../scripts/ops/deploy-cloudflare-worker.mjs", import.meta.url),
    "utf8",
  );
  assert.match(script, /WRANGLER_BIN/);
  assert.match(script, /shell:\s*false/);
  assert.match(script, /"rollback"/);
  assert.match(script, /Could not list Worker secrets/);
  assert.doesNotMatch(script, /localeCompare/);

  // Verify subprocess argument preservation with spaces when shell: false.
  const marker = "mc-sha:abc1234 mc-worker-hash:0123456789ab";
  const res = spawnSync(
    process.execPath,
    ["-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", "--message", marker],
    { encoding: "utf8", shell: false },
  );
  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout.trim()), ["--message", marker]);
});

test("findMissingSecrets checks secret names without requiring values", () => {
  assert.deepEqual(
    findMissingSecrets([{ name: "VOICE_CAPABILITY_SECRET" }, { name: "VOICE_SERVICE_SECRET" }]),
    [],
  );
  assert.deepEqual(findMissingSecrets([{ name: "VOICE_CAPABILITY_SECRET" }]), [
    "VOICE_SERVICE_SECRET",
  ]);
  assert.deepEqual(findMissingSecrets("invalid-json"), [
    "VOICE_CAPABILITY_SECRET",
    "VOICE_SERVICE_SECRET",
  ]);
});

test("voice-deploy workflow listens to Vercel Production deployment_status and uses least-privilege secrets", () => {
  const yml = readFileSync(
    new URL("../.github/workflows/voice-deploy.yml", import.meta.url),
    "utf8",
  );
  assert.match(yml, /deployment_status:/);
  assert.match(yml, /branches:\s*\[main\]/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /cancel-in-progress:\s*false/);
  assert.match(yml, /CLOUDFLARE_API_TOKEN/);
  assert.match(yml, /CLOUDFLARE_ACCOUNT_ID/);
  assert.match(yml, /merge-base --is-ancestor/);
  assert.match(yml, /deploy-cloudflare-worker\.mjs/);
  assert.doesNotMatch(yml, /sk_live_|pk_live_|gsk_|cfut_/i);
});
