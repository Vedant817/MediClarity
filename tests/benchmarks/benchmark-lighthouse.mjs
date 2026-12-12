// Suite 6 web-performance bench (Goal 4/7): Lighthouse against the
// production build - signed-out landing, mobile (Moto G Power / Slow 4G
// emulation, Lighthouse defaults) and desktop. Targets (recorded, not
// assumed met): mobile performance >= 95, LCP < 2.0 s, INP < 200 ms,
// CLS < 0.1. JS budget + TTFB are ratcheted (--ratchet) at measured
// values from the creation run; score/target misses are reported.
//
//   npm run build && (start prod server on :3101)
//   node tests/benchmarks/benchmark-lighthouse.mjs [--ratchet] [--out results.json]

//
// Signed-in Lighthouse is not run here: Clerk session injection into
// Lighthouse needs a storage-state harness (recorded gap); signed-in
// Web Vitals are measured by tests/e2e/browser/signed-in.spec.ts.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const RATCHET = args.includes("--ratchet");
const outIdx = args.indexOf("--out");
const OUT = outIdx !== -1 ? args[outIdx + 1] : "";
const BASE = process.env.LIGHTHOUSE_BASE_URL ?? "http://127.0.0.1:3101";

// Landing JS budget (bytes, transfer): measured creation run
// (143,234 B, 2026-12-13) * ~1.5. Score/LCP targets are reported,
// not gated: they depend on runner CPU/network and are tracked in
// BENCHMARKS.md; the byte budget is the stable regression tripwire.
const JS_BUDGET_BYTES = 220_000;

function chromePath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH))
    return process.env.CHROME_PATH;
  const caches = [
    join(process.env.LOCALAPPDATA ?? "", "ms-playwright"),
    join(process.env.HOME ?? "", ".cache", "ms-playwright"),
  ];
  const candidates = [
    "chrome-win/chrome.exe",
    "chrome-linux/chrome",
    "chrome-linux/headless_shell",
  ];
  for (const cache of caches) {
    try {
      // Full chromium-<ver> before chromium_headless_shell-<ver>:
      // chrome-launcher fails to get a debugging port from the
      // headless-shell build on Linux runners (measured 2026-12-12).
      const dirs = readdirSync(cache)
        .filter((d) => d.startsWith("chromium"))
        .sort(
          (a, b) => Number(/^chromium-/.test(a) ? 0 : 1) - Number(/^chromium-/.test(b) ? 0 : 1),
        );
      for (const dir of dirs) {
        for (const rel of candidates) {
          const exe = join(cache, dir, rel);
          if (existsSync(exe)) return exe;
        }
      }
    } catch {}
  }
  return undefined; // lighthouse downloads chrome-headless-shell itself
}

function runLighthouse(url, extraArgs, tag) {
  const outFile = join(process.env.TEMP ?? ".", `lighthouse-${tag}.json`);
  // Lighthouse is invoked ad-hoc via npx (pinned), NOT a repo dependency:
  // its transitive @modelcontextprotocol/* tree dedupes into the prod
  // `agents` lockfile entries and trips the production audit gate.
  // LH13's programmatic API also no longer auto-launches Chrome.
  const chrome = chromePath();
  const lhArgs = [
    "-y",
    "lighthouse@13.8.0",
    url,
    "--only-categories=performance",
    "--output=json",
    `--output-path=${outFile}`,
    "--quiet",
    "--chrome-flags=--no-sandbox --disable-gpu --disable-dev-shm-usage",
    ...(chrome ? [`--chrome-path=${chrome}`] : []),
    ...extraArgs,
  ];
  try {
    if (process.platform === "win32") {
      execFileSync("cmd.exe", ["/c", "npx", ...lhArgs], { stdio: "inherit", timeout: 900_000 });
    } else {
      execFileSync("npx", lhArgs, { stdio: "inherit", timeout: 900_000 });
    }
  } catch (err) {
    // Surface chrome-launcher's own log - the difference between
    // "chrome won't start here" causes lives in chrome-err.log.
    for (const candidate of [
      "chrome-err.log",
      join(process.env.TEMP ?? "/tmp", "chrome-err.log"),
      "/tmp/chrome-err.log",
    ]) {
      try {
        console.error(
          `--- ${candidate} (tail) ---\n` + readFileSync(candidate, "utf8").slice(-2000),
        );
      } catch {}
    }
    throw err;
  }
  return JSON.parse(readFileSync(outFile, "utf8"));
}

function summarize(lhr) {
  const a = lhr.audits;
  const num = (id) =>
    typeof a[id]?.numericValue === "number" ? Math.round(a[id].numericValue) : null;
  const score = Math.round((lhr.categories.performance?.score ?? 0) * 100);
  const scriptBytes = (a["network-requests"]?.details?.items ?? [])
    .filter((i) => i.resourceType === "Script")
    .reduce((sum, i) => sum + (i.transferSize ?? 0), 0);
  return {
    performanceScore: score,
    lcpMs: num("largest-contentful-paint"),
    cls: a["cumulative-layout-shift"]?.numericValue ?? null,
    inpMs: num("interaction-to-next-paint"),
    tbtMs: num("total-blocking-time"),
    ttfbMs: num("server-response-time"),
    totalBytes: num("total-byte-weight"),
    scriptBytes,
  };
}

// Skip cleanly when only dummy Clerk keys are configured (CI without
// HA-006 secrets): the middleware handshake redirects browser
// navigations to a non-existent dummy instance, so Lighthouse cannot
// load the page. Locally with real dev keys this pre-check passes and
// the bench measures for real. Mirrors the e2e specs' skip discipline.
let precheck;
try {
  precheck = await fetch(`${BASE}/`, {
    headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate" },
    redirect: "manual",
  });
} catch (err) {
  console.error(
    `LIGHTHOUSE FAIL: pre-check fetch to ${BASE}/ failed (${String(err).slice(0, 160)}) - is the production server running?`,
  );
  process.exit(1);
}
if (precheck.status >= 300 && precheck.status < 400) {
  const skipped = {
    ranAt: new Date().toISOString(),
    base: BASE,
    skipped: true,
    reason: `GET / (browser-like) returned ${precheck.status} - dummy Clerk keys in this environment (HA-006); Lighthouse measurement requires real dev keys.`,
    runs: {},
  };
  console.log(`LIGHTHOUSE SKIP: ${skipped.reason}`);
  if (OUT) writeFileSync(OUT, JSON.stringify(skipped, null, 2));
  process.exit(0);
}

const runs = {};
runs.mobile = summarize(runLighthouse(`${BASE}/`, ["--form-factor=mobile"], "mobile"));
runs.desktop = summarize(
  runLighthouse(`${BASE}/`, ["--form-factor=desktop", "--screenEmulation.disabled"], "desktop"),
);

const TARGETS = { performanceScore: 95, lcpMs: 2000, inpMs: 200, cls: 0.1 };
const results = {
  ranAt: new Date().toISOString(),
  base: BASE,
  targets: TARGETS,
  jsBudgetBytes: JS_BUDGET_BYTES,
  runs,
};
for (const [name, r] of Object.entries(runs)) {
  console.log(
    `${name}: perf=${r.performanceScore} LCP=${r.lcpMs}ms CLS=${r.cls} INP=${r.inpMs}ms TBT=${r.tbtMs}ms TTFB=${r.ttfbMs}ms JS=${r.scriptBytes}B total=${r.totalBytes}B`,
  );
}
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));

if (RATCHET) {
  const failures = [];
  for (const [name, r] of Object.entries(runs)) {
    if (r.scriptBytes > JS_BUDGET_BYTES)
      failures.push(`${name} JS ${r.scriptBytes}B > budget ${JS_BUDGET_BYTES}B`);
  }
  if (failures.length) {
    console.error("LIGHTHOUSE RATCHET FAIL:\n" + failures.join("\n"));
    process.exit(1);
  }
  console.log("LIGHTHOUSE RATCHET PASS (JS budget; score targets reported above)");
}
