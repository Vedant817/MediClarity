// Suite 6 signed-in measurement (Goal 4/7): Lighthouse (mobile) against
// the signed-in /dashboard via a real Clerk dev session (testing ticket,
// same flow as tests/e2e/browser/clerk-auth.ts), plus a Playwright
// interaction-timing INP proxy and an offline-reload probe. Hosted/local
// prod server only - no model execution.
//
//   node --experimental-strip-types tests/benchmarks/benchmark-lighthouse-signedin.mjs [--out results.json]
//
// Requires: production server on BASE (default :3101) started with real
// Clerk dev keys in .env. Skips loudly without usable keys (HA-006).
//
// Method (revised 2026-12-25): Chrome is spawned EXTERNALLY (own process,
// profile, debug port); Playwright signs in over CDP, disconnects, and
// Lighthouse connects to the same live browser. The previous relaunch
// method loses the Clerk session cookie between processes (LH lands on
// /login - measured repeatedly; the Goal-6 row this replaced was
// login-page metrics), and CDP-connect to a Playwright-owned browser
// fails Page.navigate Target-closed (also measured). PW_CHROME_EXE
// overrides the browser binary (Playwright cache auto-detected).

import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { clerk, clerkSetup, setupClerkTestingToken } from "@clerk/testing/playwright";
import { ensureE2eUser } from "../e2e/browser/clerk-user.ts";
import { e2eUserEmail, clerkKeysStatus } from "../e2e/browser/e2e-env.ts";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT = outIdx !== -1 ? args[outIdx + 1] : "";
const BASE = process.env.LIGHTHOUSE_BASE_URL ?? "http://127.0.0.1:3101";

if (!clerkKeysStatus().usable) {
  const skipped = {
    ranAt: new Date().toISOString(),
    skipped: true,
    reason:
      "Clerk dev keys absent/unusable (HA-006); signed-in Lighthouse requires a real dev session.",
  };
  console.log(`SIGNED-IN LIGHTHOUSE SKIP: ${skipped.reason}`);
  if (OUT) writeFileSync(OUT, JSON.stringify(skipped, null, 2));
  process.exit(0);
}

const port = await new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, "127.0.0.1", () => {
    const p = srv.address().port;
    srv.close(() => resolve(p));
  });
});

await clerkSetup();
const userDataDir = mkdtempSync(join(tmpdir(), "lh-signedin-"));
const chromeExeEarly = findChromeExe();
if (!chromeExeEarly) {
  const failed = {
    ranAt: new Date().toISOString(),
    base: BASE,
    route: "/dashboard (signed-in)",
    error: "no Chrome/Chromium executable found (PW_CHROME_EXE unset, no Playwright cache)",
  };
  console.log(`SIGNED-IN LIGHTHOUSE FAIL: ${failed.error}`);
  if (OUT) writeFileSync(OUT, JSON.stringify(failed, null, 2));
  rmSync(userDataDir, { recursive: true, force: true });
  process.exit(0);
}
const chrome = spawn(
  chromeExeEarly,
  [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "about:blank",
  ],
  { stdio: "ignore" },
);
// Kill the external Chrome and wait for exit before removing its profile;
// on Windows the profile lock outlives kill() by a beat (EPERM measured),
// so wait for the exit event, then let rmSync retry transient locks.
async function cleanupProfile() {
  chrome.kill();
  await Promise.race([
    once(chrome, "exit").catch(() => {}),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}
for (let i = 0; i < 40; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`);
    if (r.ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 500));
  if (i === 39) throw new Error("Chrome CDP endpoint never came up");
}
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const context = browser.contexts()[0];
const page = context.pages()[0] ?? (await context.newPage());
await setupClerkTestingToken({ page });
const emailAddress = process.env.E2E_CLERK_USER_EMAIL || e2eUserEmail();
await ensureE2eUser(process.env.CLERK_SECRET_KEY, emailAddress);
await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
await clerk.loaded({ page });
await clerk.signIn({ page, emailAddress });
await page.goto(`${BASE}/dashboard`, { waitUntil: "networkidle", timeout: 60000 });

// INP proxy: PerformanceEventTiming emits nothing in headless shell
// for synthetic clicks (measured 0 entries, trusted and untrusted), so
// measure click -> double-rAF paint manually in-document. Labeled
// proxy, not spec INP; field INP needs real users (F-SU-18).
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(500);
const inpProbe = await page.evaluate(async () => {
  const btn =
    document.querySelector('button[aria-label*="menu" i]') ??
    document.querySelector('button[aria-label*="open" i]') ??
    document.querySelector("header button, nav button, main button");
  if (!btn) return { ms: null, target: null };
  const label = btn.getAttribute("aria-label") ?? btn.textContent?.trim().slice(0, 40) ?? "button";
  const t0 = performance.now();
  btn.click();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { ms: Math.round(performance.now() - t0), target: label };
});
const inpMaxMs = inpProbe.ms;

// Offline probe: go offline and reload - record whether an app shell /
// error state renders instead of a browser error page.
await context.setOffline(true);
let offline = { reloaded: false, shellPresent: false, title: null };
try {
  await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
  offline.reloaded = true;
  offline.title = await page.title().catch(() => null);
  offline.shellPresent = await page
    .locator("text=/MediClarity|sign in|dashboard/i")
    .first()
    .isVisible()
    .catch(() => false);
} catch {}
await context.setOffline(false);
await page.goto(`${BASE}/dashboard`, { waitUntil: "networkidle", timeout: 60000 });

// Disconnect Playwright only; the external Chrome keeps running with
// the live Clerk session for phase 2.
await browser.close().catch(() => {});

// Phase 2: Lighthouse connects to the SAME external Chrome over CDP
// (--port), so the session cookie is live during its navigation.
import { existsSync, readdirSync } from "node:fs";
function findChromeExe() {
  if (process.env.PW_CHROME_EXE) return process.env.PW_CHROME_EXE;
  const caches = [
    join(process.env.LOCALAPPDATA ?? "", "ms-playwright"),
    join(process.env.HOME ?? "", ".cache", "ms-playwright"),
  ];
  for (const cache of caches) {
    try {
      const dirs = readdirSync(cache)
        .filter((d) => /^chromium-\d/.test(d))
        .sort()
        .reverse();
      for (const dir of dirs) {
        for (const rel of ["chrome-win/chrome.exe", "chrome-linux/chrome"]) {
          const exe = join(cache, dir, rel);
          if (existsSync(exe)) return exe;
        }
      }
    } catch {}
  }
  return null;
}
const chromeExe = findChromeExe();
const outFile = join(tmpdir(), "lighthouse-signedin.json");
let lhr = null;
let lhError = null;
if (!chromeExe) {
  lhError = "chrome executable not found in ms-playwright cache";
} else {
  // Fresh Chrome launch reusing the signed-in profile dir (cookies
  // persist): CDP-connect to a Playwright-owned browser fails with
  // Target-closed/NO_NAVSTART (measured), launch mode does not.
  try {
    const lhArgs = [
      "-y",
      "lighthouse@13.8.0",
      `${BASE}/dashboard`,
      "--only-categories=performance",
      "--output=json",
      `--output-path=${outFile}`,
      "--quiet",
      `--port=${port}`,
      "--form-factor=mobile",
    ];
    if (process.platform === "win32") {
      execFileSync("cmd.exe", ["/c", "npx", ...lhArgs], { stdio: "inherit", timeout: 900000 });
    } else {
      execFileSync("npx", lhArgs, { stdio: "inherit", timeout: 900000 });
    }
    lhr = JSON.parse(readFileSync(outFile, "utf8"));
  } catch (err) {
    lhError = String(err).slice(0, 400);
  }
}
if (!lhr) {
  const failed = {
    ranAt: new Date().toISOString(),
    base: BASE,
    route: "/dashboard (signed-in)",
    error: lhError,
    inpProxyMs: inpMaxMs,
    offline,
  };
  console.log(`SIGNED-IN LIGHTHOUSE FAIL: ${lhError}`);
  if (OUT) writeFileSync(OUT, JSON.stringify(failed, null, 2));
  await cleanupProfile();
  process.exit(0);
}
const a = lhr.audits;
const num = (id) =>
  typeof a[id]?.numericValue === "number" ? Math.round(a[id].numericValue) : null;
const scriptBytes = (a["network-requests"]?.details?.items ?? [])
  .filter((i) => i.resourceType === "Script")
  .reduce((sum, i) => sum + (i.transferSize ?? 0), 0);

const results = {
  ranAt: new Date().toISOString(),
  base: BASE,
  route: "/dashboard (signed-in, Clerk dev session)",
  lighthouse: {
    performanceScore: Math.round((lhr.categories.performance?.score ?? 0) * 100),
    lcpMs: num("largest-contentful-paint"),
    cls: a["cumulative-layout-shift"]?.numericValue ?? null,
    tbtMs: num("total-blocking-time"),
    ttfbMs: num("server-response-time"),
    scriptBytes,
  },
  finalUrl: lhr.finalDisplayedUrl ?? null,
  finalUrlIsDashboard: String(lhr.finalDisplayedUrl ?? "").includes("/dashboard"),
  inpProxyMs: inpMaxMs,
  inpProxyTarget: inpProbe.target,
  inpProxyMethod:
    "click -> double-rAF paint (lab proxy; PerformanceEventTiming emits nothing in headless shell, measured)",
  offline,
};
console.log(
  `signed-in mobile: perf=${results.lighthouse.performanceScore} LCP=${results.lighthouse.lcpMs}ms CLS=${results.lighthouse.cls} JS=${scriptBytes}B INP-proxy=${inpMaxMs}ms offline=${JSON.stringify(offline)}`,
);
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));
await cleanupProfile();
