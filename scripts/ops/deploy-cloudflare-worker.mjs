#!/usr/bin/env node
// Deterministic, idempotent Cloudflare Voice Worker deployer.
// Used identically by `.github/workflows/voice-deploy.yml` (triggered after
// Vercel Production deployments or pushes to `main`) and locally via
// `npm run voice:sync` / `npm run deploy:all`.
//
// Security: never prints secret values; only inspects secret *names* returned
// by `wrangler secret list`.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const WORKER_DIR = join(REPO_ROOT, "cloudflare", "voice-agent");
const WRANGLER_BIN = join(WORKER_DIR, "node_modules", "wrangler", "bin", "wrangler.js");
const DEFAULT_HEALTH_URL =
  "https://mediclarity-voice-agent.mediclarity-voice-agent.workers.dev/health";
const REQUIRED_SECRET_NAMES = ["VOICE_CAPABILITY_SECRET", "VOICE_SERVICE_SECRET"];
const ROOT_FILES_TO_HASH = ["wrangler.jsonc", "package.json", "package-lock.json", "tsconfig.json"];
const HASH_MARKER_PREFIX = "mc-worker-hash:";

function cmpCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function collectFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    cmpCodePoint(a.name, b.name),
  );
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".wrangler", "dist", "dist-dry", "test"].includes(entry.name)) continue;
      collectFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Compute a deterministic 12-hex SHA-256 fingerprint of all runtime inputs
 * that affect the deployed Cloudflare Worker bundle and config.
 */
export function computeWorkerHash(workerDir = WORKER_DIR) {
  const hash = createHash("sha256");
  const candidates = [];
  for (const name of ROOT_FILES_TO_HASH) {
    const full = join(workerDir, name);
    if (existsSync(full) && statSync(full).isFile()) candidates.push(full);
  }
  collectFiles(join(workerDir, "src"), candidates);
  candidates.sort((a, b) => cmpCodePoint(relative(workerDir, a), relative(workerDir, b)));

  for (const file of candidates) {
    const rel = relative(workerDir, file).replaceAll("\\", "/");
    hash.update(rel);
    hash.update("\0");
    // Normalize CRLF -> LF so Windows and Linux CI compute identical hashes.
    const content = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    hash.update(content);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function parseDeploymentsList(deploymentsJson) {
  let list;
  try {
    list = typeof deploymentsJson === "string" ? JSON.parse(deploymentsJson) : deploymentsJson;
  } catch {
    return null;
  }
  return Array.isArray(list) ? list : null;
}

/**
 * Extract the live `mc-worker-hash:<hash>` marker from `wrangler deployments list --json`
 * (which wrangler returns ascending by created_on, oldest first).
 * Only skips consecutive `triggered_by: "secret"` entries so a manual deploy
 * or rollback without a marker is never masked by an older release.
 */
export function latestDeployedWorkerHash(deploymentsJson) {
  const list = parseDeploymentsList(deploymentsJson);
  if (!list || list.length === 0) return null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const annotations = list[i]?.annotations ?? {};
    const msg = String(annotations["workers/message"] ?? "");
    const match = msg.match(/mc-worker-hash:([a-f0-9]{12})/i);
    if (match) return match[1].toLowerCase();
    const triggeredBy = String(annotations["workers/triggered_by"] ?? "").toLowerCase();
    if (triggeredBy !== "secret") return null;
  }
  return null;
}

/**
 * Extract the newest deployed Worker version ID for rollback if a post-deploy
 * health check fails.
 */
export function latestDeployedVersionId(deploymentsJson) {
  const list = parseDeploymentsList(deploymentsJson);
  if (!list || list.length === 0) return null;
  const newest = list[list.length - 1];
  const versionId = newest?.versions?.[0]?.version_id;
  return typeof versionId === "string" && versionId.trim() ? versionId.trim() : null;
}

/** Extract the live `mc-sha:<sha>` marker from the active deployment (or null). */
export function latestDeployedGitSha(deploymentsJson) {
  const list = parseDeploymentsList(deploymentsJson);
  if (!list || list.length === 0) return null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const annotations = list[i]?.annotations ?? {};
    const msg = String(annotations["workers/message"] ?? "");
    const match = msg.match(/mc-sha:([a-f0-9]{7,40})/i);
    if (match) return match[1].toLowerCase();
    const triggeredBy = String(annotations["workers/triggered_by"] ?? "").toLowerCase();
    if (triggeredBy !== "secret") return null;
  }
  return null;
}

/** Return any required Worker secret names missing from `wrangler secret list` JSON. */
export function findMissingSecrets(secretsJson, required = REQUIRED_SECRET_NAMES) {
  let list;
  try {
    list = typeof secretsJson === "string" ? JSON.parse(secretsJson) : secretsJson;
  } catch {
    return [...required];
  }
  if (!Array.isArray(list)) return [...required];
  const present = new Set(
    list.map((entry) => (typeof entry?.name === "string" ? entry.name : "")).filter(Boolean),
  );
  return required.filter((name) => !present.has(name));
}

export function isAlreadyDeployed(workerHash, deploymentsJson) {
  const live = latestDeployedWorkerHash(deploymentsJson);
  return live !== null && live === workerHash.toLowerCase();
}

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    force: false,
    skipTests: false,
    healthUrl: DEFAULT_HEALTH_URL,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--skip-tests") opts.skipTests = true;
    else if (arg === "--health-url" && argv[i + 1]) {
      opts.healthUrl = argv[i + 1];
      i += 1;
    }
  }
  return opts;
}

function runWrangler(args, { capture = false } = {}) {
  if (!existsSync(WRANGLER_BIN)) {
    throw new Error(
      `Wrangler binary not found at ${WRANGLER_BIN}. Run \`npm --prefix cloudflare/voice-agent ci\` first.`,
    );
  }
  // Never pass dynamic args (like `--message`) through `shell: true`: on Windows
  // `cmd.exe` splits whitespace-containing values across argv tokens.
  const result = spawnSync(process.execPath, [WRANGLER_BIN, ...args], {
    cwd: WORKER_DIR,
    encoding: "utf8",
    shell: false,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  return result;
}

function runGit(args, { cwd = REPO_ROOT, capture = false } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    shell: false,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  return result;
}

function runNpmScript(script) {
  const isWin = process.platform === "win32";
  // Hardcoded static script names only (no dynamic args).
  const result = spawnSync("npm", ["run", script], {
    cwd: WORKER_DIR,
    encoding: "utf8",
    shell: isWin,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result;
}

function resolveGitShortSha() {
  const res = runGit(["rev-parse", "--short", "HEAD"], { capture: true });
  return res.status === 0 && res.stdout.trim() ? res.stdout.trim() : "local";
}

async function waitForHealth(healthUrl) {
  if (!healthUrl.startsWith("https://")) {
    throw new Error(`Health URL must use https:// (got ${healthUrl})`);
  }
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(10_000) });
      if (response.ok) {
        const body = await response.json().catch(() => null);
        if (body?.ok === true) {
          console.log(`Health check OK (${response.status}): ${healthUrl}`);
          return;
        }
      }
      console.warn(`Health check attempt ${attempt}/6 returned ${response.status}; retrying...`);
    } catch (error) {
      console.warn(
        `Health check attempt ${attempt}/6 failed (${error instanceof Error ? error.message : String(error)}); retrying...`,
      );
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 2_500));
  }
  throw new Error(`Worker deployed, but health check did not return ok=true at ${healthUrl}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const workerHash = computeWorkerHash(WORKER_DIR);
  const shortSha = resolveGitShortSha();
  console.log(`Worker fingerprint: ${workerHash} (git ${shortSha})`);

  const authCheck = runWrangler(["whoami"], { capture: true });
  if (authCheck.status !== 0) {
    console.error(
      "Cloudflare auth check failed. Run `npm --prefix cloudflare/voice-agent exec -- wrangler login` locally or set CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID in CI.",
    );
    process.exit(1);
  }

  let previousVersionId = null;
  const deployments = runWrangler(["deployments", "list", "--json"], { capture: true });
  if (deployments.status === 0) {
    previousVersionId = latestDeployedVersionId(deployments.stdout);
    if (!opts.force && isAlreadyDeployed(workerHash, deployments.stdout)) {
      if (opts.dryRun) {
        console.log(
          `Note (dry-run): live Worker already matches ${HASH_MARKER_PREFIX}${workerHash}; running checks anyway.`,
        );
      } else {
        console.log(
          `Cloudflare Worker already deployed at ${HASH_MARKER_PREFIX}${workerHash}; skipping redundant deploy (pass --force to override).`,
        );
        await waitForHealth(opts.healthUrl);
        return;
      }
    }
  } else if (!opts.dryRun) {
    throw new Error(
      `Failed to read current Cloudflare deployments (exit ${deployments.status}); refusing blind deploy without rollback baseline.`,
    );
  }

  const secretsRes = runWrangler(["secret", "list"], { capture: true });
  if (secretsRes.status === 0) {
    const missing = findMissingSecrets(secretsRes.stdout);
    if (missing.length > 0) {
      const msg = `Missing required Cloudflare Worker secrets: ${missing.join(", ")}. Set them with \`npx wrangler secret put <NAME>\` inside cloudflare/voice-agent/.`;
      if (opts.dryRun) {
        console.warn(`WARNING (dry-run): ${msg}`);
      } else {
        throw new Error(msg);
      }
    } else {
      console.log(`Required Worker secrets present: ${REQUIRED_SECRET_NAMES.join(", ")}`);
    }
  } else {
    const msg =
      "Could not list Worker secrets (non-zero exit from `wrangler secret list`). Ensure the API token has Workers Scripts Read/Edit.";
    if (opts.dryRun) {
      console.warn(`WARNING (dry-run): ${msg}`);
    } else {
      throw new Error(msg);
    }
  }

  if (!opts.skipTests) {
    for (const script of ["cf-typegen", "test", "typecheck"]) {
      console.log(`Running worker npm run ${script}...`);
      const res = runNpmScript(script);
      if (res.status !== 0) process.exit(res.status ?? 1);
    }
  }

  const message = `mc-sha:${shortSha} ${HASH_MARKER_PREFIX}${workerHash}`;
  if (opts.dryRun) {
    console.log("Running wrangler deploy --dry-run...");
    const dry = runWrangler(["deploy", "--dry-run"]);
    if (dry.status !== 0) process.exit(dry.status ?? 1);
    console.log(`Dry run succeeded (would deploy with message: "${message}").`);
    return;
  }

  console.log(`Deploying Cloudflare Worker (${message})...`);
  const deployRes = runWrangler(["deploy", "--message", message]);
  if (deployRes.status !== 0) process.exit(deployRes.status ?? 1);

  try {
    await waitForHealth(opts.healthUrl);
  } catch (healthError) {
    if (previousVersionId) {
      console.error(
        `Health check failed after deploy — rolling back Worker to previous version ${previousVersionId}...`,
      );
      const rollbackRes = runWrangler([
        "rollback",
        previousVersionId,
        "--yes",
        "--message",
        `mc-auto-rollback health-failed ${shortSha}`,
      ]);
      if (rollbackRes.status === 0) {
        console.error(`Rollback to ${previousVersionId} succeeded.`);
      } else {
        console.error(
          `Automatic rollback FAILED (exit ${rollbackRes.status}). Run \`npx wrangler rollback ${previousVersionId} --yes\` inside cloudflare/voice-agent/ immediately.`,
        );
      }
    } else {
      console.error(
        "Health check failed and no previous Worker version ID was captured — inspect Cloudflare dashboard immediately.",
      );
    }
    throw healthError;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
