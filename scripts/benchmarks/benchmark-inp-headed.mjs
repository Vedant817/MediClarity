// F-SU-18 headed production-build INP measurement.
//
// Existing harnesses cannot produce this number: the signed-in Playwright
// spec (tests/e2e/browser/signed-in.spec.ts) runs the Playwright-bundled
// headless shell, where PerformanceEventTiming either emits nothing or
// pins at the 16 ms floor with null values (BENCHMARKS.md 2026-12-26
// entry), and tests/benchmarks/benchmark-lighthouse-signedin.mjs spawns
// Chrome with --headless=new by construction. This bench instead launches
// the installed system Chrome HEADED (headless:false) against a
// production server (`next start`), signs in with the synthetic Clerk
// dev-instance user via @clerk/testing (same sanctioned flow as the
// signed-in spec — no auth bypass), installs a buffered `event`
// PerformanceObserver before navigation, drives trusted input
// (Playwright mouse/touch/keyboard = CDP Input events) through dashboard
// interactions and the nav cycle, and groups entries by interactionId
// per the INP spec: each interaction's duration is the max entry
// duration in its group; INP is the max over interactions. p50/p95/max
// are reported over per-interaction durations (nearest-rank), plus the
// raw max entry duration for comparability with the signed-in spec.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-inp-headed.mjs [--out results.json] [--modes desktop,mobile] [--base http://127.0.0.1:3101] [--chrome-exe <path>]
//
// Requires: production server on --base (default http://127.0.0.1:3101)
// and usable Clerk dev keys in .env (skips loudly without them, HA-006).
// Config comes from CLI args and the e2e-env helpers (the no-stray-env
// guard forbids direct env reads in scripts/). --chrome-exe defaults to
// the system Chrome install, then the Playwright browser cache.
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { clerk, clerkSetup, setupClerkTestingToken } from "@clerk/testing/playwright";
import { ensureE2eUser } from "../../tests/e2e/browser/clerk-user.ts";
import {
  clerkKeysStatus,
  e2eClerkSecretKey,
  e2eUserEmail,
} from "../../tests/e2e/browser/e2e-env.ts";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = opt("--out", "");
const MODES = opt("--modes", "desktop,mobile")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const BASE = opt("--base", "http://127.0.0.1:3101").replace(/\/$/, "");

if (!clerkKeysStatus().usable) {
  const skipped = {
    ranAt: new Date().toISOString(),
    skipped: true,
    reason:
      "Clerk dev keys absent/unusable (HA-006); headed signed-in INP requires a real dev session.",
  };
  console.log(`INP HEADED SKIP: ${skipped.reason}`);
  if (OUT) writeFileSync(OUT, JSON.stringify(skipped, null, 2));
  process.exit(0);
}

function findChromeExe(explicit) {
  if (explicit) return explicit;
  const system = [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  ];
  for (const exe of system) if (existsSync(exe)) return exe;
  const caches =
    process.platform === "win32"
      ? [join(homedir(), "AppData", "Local", "ms-playwright")]
      : [join(homedir(), ".cache", "ms-playwright")];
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

const chromeExe = findChromeExe(opt("--chrome-exe", ""));
if (!chromeExe || !existsSync(chromeExe)) {
  const failed = {
    ranAt: new Date().toISOString(),
    base: BASE,
    error:
      "no Chrome/Chromium executable found (--chrome-exe unset, no system Chrome, no Playwright cache)",
  };
  console.log(`INP HEADED FAIL: ${failed.error}`);
  if (OUT) writeFileSync(OUT, JSON.stringify(failed, null, 2));
  process.exit(0);
}

const round2 = (v) => Math.round(v * 100) / 100;

function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return null;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1),
  );
  return sortedAsc[idx];
}

function summarize(collected) {
  const entries = [...collected.values()];
  const groups = new Map();
  for (const e of entries) {
    if (!e.interactionId) continue;
    const g = groups.get(e.interactionId) ?? {
      interactionId: e.interactionId,
      durationMs: 0,
      names: new Set(),
      pages: new Set(),
    };
    g.durationMs = Math.max(g.durationMs, e.duration);
    g.names.add(e.name);
    g.pages.add(e.page);
    groups.set(e.interactionId, g);
  }
  const interactions = [...groups.values()]
    .map((g) => ({
      interactionId: g.interactionId,
      durationMs: round2(g.durationMs),
      names: [...g.names],
      pages: [...g.pages],
    }))
    .sort((a, b) => a.durationMs - b.durationMs);
  const durations = interactions.map((i) => i.durationMs);
  return {
    eventEntryCount: entries.length,
    interactionCount: interactions.length,
    inpMs: durations.length ? durations[durations.length - 1] : null,
    rawMaxEntryMs: entries.length ? round2(Math.max(...entries.map((e) => e.duration))) : null,
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    maxMs: durations.length ? durations[durations.length - 1] : null,
    perInteractionDurationsMs: durations,
    interactions,
    entriesCountByName: entries.reduce(
      (acc, e) => ({ ...acc, [e.name]: (acc[e.name] ?? 0) + 1 }),
      {},
    ),
  };
}

async function snapshot(page, collected) {
  const data = await page
    .evaluate(() => {
      const w = window;
      const routeAt = (t) => {
        const tl = w.__inpRouteTimeline ?? [];
        let route = location.pathname;
        for (const seg of tl) {
          if (seg.at <= t) route = seg.route;
          else break;
        }
        return route;
      };
      const pack = (list) =>
        list.map((e) => ({
          name: e.name,
          startTime: Math.round(e.startTime * 100) / 100,
          duration: Math.round(e.duration * 100) / 100,
          interactionId: e.interactionId ?? 0,
          processingStart: Math.round((e.processingStart ?? 0) * 100) / 100,
          docId: w.__inpDocId ?? "nodoc",
          route: routeAt(e.startTime),
        }));
      return {
        observed: w.__inpEvents ?? [],
        buffered: pack(performance.getEntriesByType("event")),
      };
    })
    .catch(() => ({ observed: [], buffered: [] }));
  for (const e of [...data.observed, ...data.buffered]) {
    // Dedupe by document + event identity, independent of the route the
    // snapshot happens to run on; page attribution is the route captured
    // when the event was received.
    const key = `${e.docId ?? "nodoc"}|${e.name}|${e.startTime}|${e.duration}|${e.interactionId}`;
    if (!collected.has(key)) collected.set(key, { ...e, page: e.route ?? page.url() });
  }
}

async function signIn(page, emailAddress) {
  // One retry: Clerk's client load occasionally exceeds the helper's
  // internal 30 s wait on a cold headed profile (measured F-SU-18 runs).
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await setupClerkTestingToken({ page });
      // "commit": measured mobile-emulation /login domcontentloaded
      // exceeding 60 s under box contention (runs 3-4); clerk.loaded
      // below is the real readiness gate.
      await page.goto(`${BASE}/login`, { waitUntil: "commit", timeout: 60_000 });
      await clerk.loaded({ page });
      await clerk.signIn({ page, emailAddress });
      return;
    } catch (err) {
      lastErr = err;
      await page.waitForTimeout(1500).catch(() => undefined);
    }
  }
  throw lastErr;
}

async function measureMode(browser, mode, emailAddress) {
  const isMobile = mode === "mobile";
  const context = await browser.newContext(
    isMobile
      ? {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          userAgent:
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
        }
      : { viewport: { width: 1280, height: 900 } },
  );
  const page = await context.newPage();
  // Bound every action: library-default action waits made run 3 exceed
  // 10 min when a press target was obscured (measured). Per-step errors
  // are recorded, not fatal.
  // 30 s, not 15 s: run 6 measured clerk.loaded's internal
  // waitForFunction timing out at the shorter default under contention.
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(60_000);
  // Observer before any navigation in this context (init script resets
  // per document; Node-side snapshots accumulate across the journey).
  await context.addInitScript(() => {
    const w = window;
    w.__inpEvents = [];
    // Per-document identity + route captured WHEN the observer receives an
    // event (not at snapshot time): client-side navigations keep earlier
    // events in this array, so snapshot-time attribution would recount one
    // interaction under every later route.
    try {
      w.__inpDocId = `${performance.timeOrigin}-${crypto.randomUUID()}`;
    } catch {
      w.__inpDocId = String(performance.timeOrigin);
    }
    // Route timeline for buffered entries, which carry no route of their
    // own: stamp buffered entries by the route active at their startTime
    // instead of the snapshot-time pathname.
    w.__inpRouteTimeline = [{ at: performance.now(), route: location.pathname }];
    const trackRoute = () => {
      const tl = w.__inpRouteTimeline;
      if (tl[tl.length - 1]?.route !== location.pathname) {
        tl.push({ at: performance.now(), route: location.pathname });
      }
    };
    window.addEventListener("popstate", trackRoute);
    for (const m of ["pushState", "replaceState"]) {
      const orig = history[m];
      history[m] = function (...args) {
        const r = orig.apply(this, args);
        trackRoute();
        return r;
      };
    }
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          w.__inpEvents.push({
            name: e.name,
            startTime: Math.round(e.startTime * 100) / 100,
            duration: Math.round(e.duration * 100) / 100,
            interactionId: e.interactionId ?? 0,
            processingStart: Math.round((e.processingStart ?? 0) * 100) / 100,
            docId: w.__inpDocId ?? "nodoc",
            route: location.pathname,
          });
        }
        // durationThreshold 16 (not the 104ms default): faster interactions
        // must be recorded too, otherwise inpMs is null on responsive runs
        // and p50/p95 describe only the slow tail. 16ms is the reporting
        // floor — durations at/below it are floor-quantized, not precise.
      }).observe({ type: "event", buffered: true, durationThreshold: 16 });
    } catch {}
  });
  await signIn(page, emailAddress);

  const collected = new Map();
  const steps = [];
  const step = async (label, fn) => {
    try {
      await fn();
      steps.push({ label, ok: true });
    } catch (err) {
      steps.push({ label, ok: false, error: String(err?.message ?? err).slice(0, 200) });
    }
    await page.waitForTimeout(450);
    await snapshot(page, collected);
  };
  const press = (locator) =>
    isMobile ? locator.tap({ timeout: 8_000 }) : locator.click({ timeout: 8_000 });
  const clickNav = async (nameRe) => {
    const link = page.getByRole("link", { name: nameRe }).first();
    if (!(await link.isVisible().catch(() => false))) {
      const menu = page.getByRole("button", { name: /more pages|menu/i }).first();
      if (await menu.isVisible().catch(() => false)) await press(menu);
      await page.waitForTimeout(300);
    }
    await press(link);
  };

  // "commit" not "domcontentloaded": run 3 mobile timed out waiting for
  // domcontentloaded on /dashboard; the h1 wait below is the real gate.
  await page.goto(`${BASE}/dashboard`, { waitUntil: "commit", timeout: 60_000 });
  await page.locator("h1").waitFor({ state: "visible", timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
  await snapshot(page, collected);

  // In-document interactions (no navigation): these stay in one document,
  // so their event-timing entries are retained and observable.
  await step("click h1 (dashboard)", async () => {
    await press(page.locator("h1"));
  });
  await step("click first header button (dashboard)", async () => {
    await press(page.getByRole("button").first());
  });
  await step("Escape", async () => {
    await page.keyboard.press("Escape");
  });
  await step("keyboard Tab x3 (dashboard)", async () => {
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(200);
    }
  });
  for (let cycle = 1; cycle <= 2; cycle++) {
    await step(`cycle${cycle} -> reports`, async () => {
      await clickNav(/Reports & sharing/i);
      await page.waitForURL(/\/dashboard\/reports$/, { timeout: 10_000 });
      await page.locator("h1").waitFor({ state: "visible", timeout: 30_000 });
    });
    await step(`click h1 (reports c${cycle})`, async () => {
      await press(page.locator("h1"));
    });
    await step(`cycle${cycle} -> settings`, async () => {
      await clickNav(/Settings/i);
      await page.waitForURL(/\/dashboard\/settings$/, { timeout: 10_000 });
      await page.locator("h1").waitFor({ state: "visible", timeout: 30_000 });
    });
    await step(`click h1 (settings c${cycle})`, async () => {
      await press(page.locator("h1"));
    });
    await step(`cycle${cycle} -> dashboard`, async () => {
      // Exact-href locator first: the skip link ("#dashboard-content")
      // also matches a /dashboard/i accessible-name search and is not
      // the nav link (measured click timeout, F-SU-18 run 1).
      await press(page.locator('a[href="/dashboard"]').first());
      await page.waitForURL(/\/dashboard$/, { timeout: 10_000 });
      await page.locator("h1").waitFor({ state: "visible", timeout: 30_000 });
    });
  }
  await step("keyboard Tab x3 (dashboard, final)", async () => {
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(200);
    }
  });
  await snapshot(page, collected);

  const headedEvidence = await page
    .evaluate(() => ({
      userAgent: navigator.userAgent,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      visibilityState: document.visibilityState,
      hasFocus: document.hasFocus(),
      supportedEntryTypes:
        typeof PerformanceObserver !== "undefined"
          ? (PerformanceObserver.supportedEntryTypes ?? null)
          : null,
    }))
    .catch(() => null);
  const shotDir = join(tmpdir(), "fsu18-inp");
  mkdirSync(shotDir, { recursive: true });
  const screenshot = join(shotDir, `${mode}.png`);
  await page.screenshot({ path: screenshot }).catch(() => undefined);

  const summary = summarize(collected);
  const finalUrl = page.url();
  await context.close().catch(() => undefined);
  return {
    mode,
    base: BASE,
    finalUrl,
    headedEvidence,
    steps,
    screenshot,
    ...summary,
    entries: [...collected.values()].sort((a, b) => a.startTime - b.startTime),
  };
}

await clerkSetup();
const emailAddress = e2eUserEmail();
const secretKey = e2eClerkSecretKey();
if (!secretKey) throw new Error("Clerk dev secret key unavailable via e2e-env helper (HA-006)");
await ensureE2eUser(secretKey, emailAddress);

// Headed launch: no headless flag anywhere; window-size asserts a real
// top-level window. Executable is the system Chrome when present.
const browser = await chromium.launch({
  headless: false,
  executablePath: chromeExe,
  args: ["--window-size=1400,1000", "--no-first-run"],
  // Measured F-SU-18: without this, Clerk JS intermittently never loads
  // on /login in headed system Chrome (clerk.loaded waitForFunction
  // timeout, both modes run 2); with it, Clerk reports loaded <8 s.
  ignoreDefaultArgs: ["--enable-automation"],
});
const results = {
  ranAt: new Date().toISOString(),
  base: BASE,
  launch: {
    headless: false,
    executablePath: chromeExe,
    args: ["--window-size=1400,1000", "--no-first-run"],
    ignoreDefaultArgs: ["--enable-automation"],
  },
  modes: {},
};
try {
  const b = await fetch(`${BASE}/login`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  results.loginProbeStatus = b?.status ?? null;
} catch {}
for (const mode of MODES) {
  try {
    results.modes[mode] = await measureMode(browser, mode, emailAddress);
  } catch (err) {
    results.modes[mode] = { mode, error: String(err?.message ?? err).slice(0, 500) };
  }
  const m = results.modes[mode];
  console.log(
    `INP ${mode}: entries=${m.eventEntryCount ?? "ERR"} interactions=${m.interactionCount ?? "-"} INP=${m.inpMs}ms p50=${m.p50Ms} p95=${m.p95Ms} rawMax=${m.rawMaxEntryMs} error=${m.error ?? ""}`,
  );
}
await browser.close().catch(() => undefined);
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));
