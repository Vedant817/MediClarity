// Suite 7 load + fault-injection bench (Goal 4/7).
//
//   node --experimental-strip-types tests/benchmarks/benchmark-load.mjs \
//     [--base http://127.0.0.1:3101] [--soak-seconds 300] [--out results.json]
//
// HTTP load: signed-out routes on the production server, concurrency
// ramp, p50/p95/p99 + error rate per route. Signed-in API load is
// covered in-process by bench:api (handler medians, in-memory Mongo).
//
// Fault injection (deterministic, no external calls):
//   - AI provider unreachable: health probe must report degraded with a
//     reason (never silent ok), bounded by the probe timeout.
//   - MongoDB unreachable: connect must fail loud within the bound.
//   - Object storage unreachable (S3 endpoint refused): put must fail
//     loud within the bound, never report success.

import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : dflt;
};
// Set fault-injection env BEFORE any src/lib import (serverEnv parses
// once at module load). The HTTP load section above does not import src.
process.env.MONGO_URI = "mongodb://127.0.0.1:9/mediclarity_faultbench";
process.env.STORAGE_PROVIDER = "s3";
process.env.S3_ENDPOINT = "http://127.0.0.1:9";
process.env.S3_BUCKET = "fault-bench";
process.env.S3_REGION = "ap-south-1";
process.env.S3_ACCESS_KEY_ID = "fault";
process.env.S3_SECRET_ACCESS_KEY = "fault";

const BASE = opt("base", "http://127.0.0.1:3101");
const SOAK_SECONDS = Number(opt("soak-seconds", 0)) || 0;
const OUT = opt("out", "");

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Math.round(sorted[idx]);
}

async function loadRoute(path, concurrency, total) {
  const latencies = [];
  let errors = 0;
  let completed = 0;
  async function worker() {
    while (completed < total) {
      completed += 1;
      const started = performance.now();
      try {
        const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
        await res.arrayBuffer();
        if (res.status >= 500) errors += 1;
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - started);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  latencies.sort((a, b) => a - b);
  return {
    path,
    concurrency,
    requests: latencies.length,
    errors,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    maxMs: Math.round(latencies[latencies.length - 1] ?? 0),
  };
}

const ROUTES = ["/", "/privacy", "/terms", "/contact", "/login", "/api/health"];
const load = [];
for (const route of ROUTES) {
  for (const concurrency of [1, 5, 20]) {
    const r = await loadRoute(route, concurrency, 120);
    load.push(r);
    console.log(
      `${route} c=${concurrency} p50=${r.p50Ms}ms p95=${r.p95Ms}ms p99=${r.p99Ms}ms err=${r.errors}/${r.requests}`,
    );
  }
}

let soak = null;
if (SOAK_SECONDS > 0) {
  const startedAt = Date.now();
  const buckets = [];
  let bucketLat = [];
  let bucketErr = 0;
  let bucketStart = Date.now();
  const deadline = startedAt + SOAK_SECONDS * 1000;
  while (Date.now() < deadline) {
    const t0 = performance.now();
    try {
      const res = await fetch(`${BASE}/api/health`, { redirect: "manual" });
      await res.arrayBuffer();
      if (res.status >= 500) bucketErr += 1;
    } catch {
      bucketErr += 1;
    }
    bucketLat.push(performance.now() - t0);
    if (Date.now() - bucketStart >= 60_000) {
      const sorted = [...bucketLat].sort((a, b) => a - b);
      buckets.push({
        minute: buckets.length,
        requests: bucketLat.length,
        errors: bucketErr,
        p95Ms: percentile(sorted, 0.95),
      });
      bucketLat = [];
      bucketErr = 0;
      bucketStart = Date.now();
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (bucketLat.length > 0) {
    const sorted = [...bucketLat].sort((a, b) => a - b);
    buckets.push({
      minute: buckets.length,
      requests: bucketLat.length,
      errors: bucketErr,
      p95Ms: percentile(sorted, 0.95),
      partial: true,
    });
  }
  soak = { seconds: SOAK_SECONDS, buckets };
  console.log(`soak ${SOAK_SECONDS}s buckets:`, JSON.stringify(buckets));
}

// ---- Fault injection (in-process, deterministic) ----
const faults = {};
{
  const { checkProviderHealth } = await import("../../src/lib/provider-health.ts");
  const deadFetch = async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:9");
  };
  const t0 = performance.now();
  const health = await checkProviderHealth(deadFetch);
  faults.aiProviderUnreachable = {
    status: health.status,
    degraded: health.degraded,
    reasons: health.reasons,
    latencyMs: Math.round(performance.now() - t0),
    pass: health.degraded === true && health.reasons.includes("provider_unreachable"),
  };
}
{
  // Mongo unreachable via the SHIPPED connectDB wrapper (env pointed at
  // a refused port before any src import): must fail loud, never hang
  // or silently succeed. Bound = shipped driver default (~30 s server
  // selection); there is no bench-side race here - a hang would take
  // the whole bench down loudly rather than pass.
  const t0 = performance.now();
  let outcome = "timeout";
  try {
    const { default: connectDB } = await import("../../src/lib/db.ts");
    await connectDB();
    outcome = "connected";
    const mongoose = (await import("mongoose")).default;
    await mongoose.disconnect();
  } catch (err) {
    outcome = `threw: ${String(err).slice(0, 120)}`;
  }
  faults.mongoUnreachable = {
    outcome,
    latencyMs: Math.round(performance.now() - t0),
    pass: outcome.startsWith("threw"),
  };
}
{
  // Storage unreachable: S3 endpoint refuses connections; upload must
  // fail loud within the bound (SDK retries capped by racing the bench).
  const t0 = performance.now();
  let outcome = "timeout";
  try {
    const { storage } = await import("../../src/lib/storage.ts");
    const put = storage.upload("data:text/plain;base64,cHJvYmU=", { folder: "fault-bench" });
    outcome = await Promise.race([
      put.then(() => "succeeded"),
      new Promise((r) => setTimeout(() => r("timeout-15s"), 15000)),
    ]);
  } catch (err) {
    outcome = `threw: ${String(err).slice(0, 120)}`;
  }
  faults.storageUnreachable = {
    outcome,
    latencyMs: Math.round(performance.now() - t0),
    pass: outcome.startsWith("threw"),
  };
}
for (const [name, f] of Object.entries(faults)) {
  console.log(
    `fault ${name}: pass=${f.pass} (${f.latencyMs}ms) ${f.outcome ?? f.reasons?.join(",") ?? ""}`,
  );
}

const results = { ranAt: new Date().toISOString(), base: BASE, load, soak, faults };
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));
const failed = Object.entries(faults).filter(([, f]) => !f.pass);
if (failed.length) {
  console.error(`FAULT FAIL: ${failed.map(([n]) => n).join(", ")}`);
  process.exit(1);
}
console.log("FAULT PASS");
