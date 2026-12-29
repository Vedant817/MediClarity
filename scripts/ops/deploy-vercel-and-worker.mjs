#!/usr/bin/env node
// Paired production deploy: deploys Vercel (`vercel --prod`) first, waits for
// `/api/health`, then deploys the Cloudflare Voice Worker via wrangler
// (skipping the Worker upload when its content hash is already live).
//
// Usage:
//   npm run deploy:all
//   npm run deploy:all -- --dry-run
//   npm run deploy:all -- --force-worker

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const WORKER_DIR = join(REPO_ROOT, "cloudflare", "voice-agent");
const WRANGLER_BIN = join(WORKER_DIR, "node_modules", "wrangler", "bin", "wrangler.js");
const DEFAULT_APP_HEALTH_URL = "https://my-mediclarity.vercel.app/api/health";

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    forceWorker: false,
    skipWorkerTests: false,
    appHealthUrl: DEFAULT_APP_HEALTH_URL,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--force-worker") opts.forceWorker = true;
    else if (arg === "--skip-worker-tests") opts.skipWorkerTests = true;
    else if (arg === "--app-health-url" && argv[i + 1]) {
      opts.appHealthUrl = argv[i + 1];
      i += 1;
    }
  }
  return opts;
}

function run(cmd, args, { capture = false } = {}) {
  const res = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (res.error) throw res.error;
  return res;
}

async function waitForAppHealth(url) {
  if (!url.startsWith("https://")) {
    throw new Error(`App health URL must use https:// (got ${url})`);
  }
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (response.ok) {
        const body = await response.json().catch(() => null);
        if (body?.status === "ok") {
          console.log(`Vercel health OK (${response.status}): ${url}`);
          return;
        }
      }
      console.warn(`Vercel health attempt ${attempt}/10 returned ${response.status}; retrying...`);
    } catch (error) {
      console.warn(
        `Vercel health attempt ${attempt}/10 failed (${error instanceof Error ? error.message : String(error)}); retrying...`,
      );
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 3_000));
  }
  throw new Error(`Vercel deploy finished, but ${url} did not return status=ok`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  console.log("Checking Vercel CLI authentication...");
  if (run("vercel", ["whoami"], { capture: true }).status !== 0) {
    throw new Error("Vercel CLI is not logged in. Run `vercel login` first.");
  }

  console.log("Checking Cloudflare Wrangler authentication...");
  if (!existsSync(WRANGLER_BIN)) {
    throw new Error(
      `Wrangler binary not found at ${WRANGLER_BIN}. Run \`npm --prefix cloudflare/voice-agent ci\` first.`,
    );
  }
  const cfAuth = spawnSync(process.execPath, [WRANGLER_BIN, "whoami"], {
    cwd: WORKER_DIR,
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (cfAuth.status !== 0) {
    throw new Error(
      "Cloudflare Wrangler is not logged in. Run `npm --prefix cloudflare/voice-agent exec -- wrangler login` first.",
    );
  }

  let vercelDeployed = false;
  if (opts.dryRun) {
    console.log("Dry run: skipping `vercel --prod` upload and running worker dry-run sync...");
  } else {
    console.log("Deploying web app to Vercel production...");
    const vercelDeploy = run("vercel", ["--prod", "--yes"]);
    if (vercelDeploy.status !== 0) process.exit(vercelDeploy.status ?? 1);
    vercelDeployed = true;
    await waitForAppHealth(opts.appHealthUrl);
  }

  const workerArgs = ["scripts/ops/deploy-cloudflare-worker.mjs"];
  if (opts.dryRun) workerArgs.push("--dry-run");
  if (opts.forceWorker) workerArgs.push("--force");
  if (opts.skipWorkerTests) workerArgs.push("--skip-tests");

  console.log("Syncing Cloudflare Voice Worker...");
  const workerRes = spawnSync(process.execPath, workerArgs, {
    cwd: REPO_ROOT,
    shell: false,
    stdio: "inherit",
  });
  if (workerRes.error) throw workerRes.error;
  if (workerRes.status !== 0) {
    if (vercelDeployed) {
      console.error(
        "SKEW WARNING: Vercel Production is live, but Cloudflare Worker sync failed. Re-run `npm run voice:sync -- --force` after fixing the error, or roll back the Vercel Production deployment in the dashboard if Voice Call is impacted.",
      );
    }
    process.exit(workerRes.status ?? 1);
  }
  console.log("Paired Vercel + Cloudflare deployment complete.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
