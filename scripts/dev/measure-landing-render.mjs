// P6: client-render measurement for the public landing page.
//
//   node scripts/dev/measure-landing-render.mjs [--url http://localhost:3101/]
//
// Runs headless Chromium (Playwright) three times per profile and reports the
// median LCP, FCP, TBT, hydration-ready proxy and JS payload. The desktop
// profile is unthrottled; the low-end profile is 4x CPU throttled, matching the
// convention Lighthouse mobile uses. This is a real browser loading the real
// production build - no credentials are needed because the landing page is
// public.
import { chromium } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
let url = arg("--url", "http://localhost:3101/");
const runs = Number(arg("--runs", "3"));

// --static serves the built landing HTML and its JS from .next, without the
// Next server or its middleware. Use it to measure the client render alone:
// with placeholder Clerk keys the middleware's handshake adds seconds to TTFB.
let staticServer = null;
if (process.argv.includes("--static")) {
  staticServer = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    const file =
      path === "/"
        ? ".next/server/app/index.html"
        : path.startsWith("/_next/static/")
          ? `.next/static/${path.slice("/_next/static/".length)}`
          : null;
    if (!file || !existsSync(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      "content-type": file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "text/html",
    });
    response.end(readFileSync(file));
  });
  await new Promise((resolve) => staticServer.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${staticServer.address().port}/`;
}

const profiles = [
  { id: "desktop", viewport: { width: 1366, height: 768 }, cpu: 1 },
  { id: "low-end", viewport: { width: 390, height: 844 }, cpu: 4 },
];

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

async function measureOnce(browser, profile) {
  const context = await browser.newContext({ viewport: profile.viewport });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  if (profile.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu });

  // Installed before any page script runs, so no long task or paint is missed.
  await page.addInitScript(() => {
    window.__renderMetrics = { lcp: null, fcp: null, longTasks: [], cls: 0 };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__renderMetrics.lcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        window.__renderMetrics.longTasks.push({ start: entry.startTime, duration: entry.duration });
    }).observe({ type: "longtask", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === "first-contentful-paint") window.__renderMetrics.fcp = entry.startTime;
    }).observe({ type: "paint", buffered: true });
    // CLS per web-vitals definition: sum of layout-shift values,
    // excluding shifts within 500ms of user input (hadRecentInput).
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (!entry.hadRecentInput) window.__renderMetrics.cls += entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  });

  await page.goto(url, { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(1000); // let the LCP candidate settle

  const metrics = await page.evaluate(async () => {
    const nav = performance.getEntriesByType("navigation")[0];
    // First idle moment after load: the main thread has finished the work
    // that hydration and the initial effects put in front of it.
    const idleAfterLoad = await new Promise((resolve) => {
      requestIdleCallback(() => resolve(performance.now()), { timeout: 3000 });
    });
    const scripts = performance
      .getEntriesByType("resource")
      .filter((entry) => /\.js(\?|$)/.test(entry.name));
    const { lcp, fcp, longTasks, cls } = window.__renderMetrics;
    // Total blocking time: the standard FCP-to-interactive sum. The idle
    // moment above stands in for interactive (there is no TTI entry).
    const tbt = longTasks
      .filter((task) => task.start >= (fcp ?? 0))
      .reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0);
    return {
      lcp,
      fcp,
      cls,
      tbt,
      longTaskCount: longTasks.length,
      longestTask: longTasks.reduce((max, task) => Math.max(max, task.duration), 0),
      ttfb: nav?.responseStart ?? null,
      domContentLoaded: nav?.domContentLoadedEventEnd ?? null,
      load: nav?.loadEventEnd ?? null,
      idleAfterLoad,
      jsBytes: scripts.reduce((sum, entry) => sum + (entry.transferSize || 0), 0),
      jsFiles: scripts.length,
      resources: scripts
        .map((entry) => ({ name: entry.name.split("/").pop(), bytes: entry.transferSize || 0 }))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 8),
    };
  });

  await context.close();
  return metrics;
}

// --chrome launches the locally installed Google Chrome instead of a
// Playwright-managed Chromium (useful where `playwright install` has
// not run — e.g. a fresh dev box with a system Chrome).
const browser = await chromium.launch(
  process.argv.includes("--chrome") ? { channel: "chrome" } : undefined,
);
const report = [];
for (const profile of profiles) {
  const runsForProfile = [];
  for (let run = 0; run < runs; run += 1) runsForProfile.push(await measureOnce(browser, profile));
  const summary = {};
  for (const key of [
    "lcp",
    "fcp",
    "cls",
    "tbt",
    "longestTask",
    "longTaskCount",
    "ttfb",
    "domContentLoaded",
    "load",
    "idleAfterLoad",
    "jsBytes",
    "jsFiles",
  ]) {
    summary[key] = median(runsForProfile.map((item) => item[key]));
  }
  summary.resources = runsForProfile[0].resources;
  report.push({
    profile: profile.id,
    cpuThrottle: profile.cpu,
    runs: runsForProfile.length,
    summary,
  });
}
await browser.close();
staticServer?.close();

console.table(
  report.map((item) => ({
    profile: item.profile,
    cpu: `${item.cpuThrottle}x`,
    runs: item.runs,
    "LCP ms": Math.round(item.summary.lcp),
    "FCP ms": Math.round(item.summary.fcp),
    CLS: Number(item.summary.cls?.toFixed(3) ?? 0),
    "TBT ms": Math.round(item.summary.tbt),
    "longest task ms": Math.round(item.summary.longestTask),
    "long tasks": item.summary.longTaskCount,
    "TTFB ms": Math.round(item.summary.ttfb),
    "hydrated-by ms": Math.round(item.summary.idleAfterLoad),
    "JS kB": Math.round(item.summary.jsBytes / 1024),
    "JS files": item.summary.jsFiles,
  })),
);

writeFileSync(
  "docs/performance/landing-render.json",
  `${JSON.stringify({ url, at: new Date().toISOString(), report }, null, 2)}\n`,
);
for (const item of report) {
  console.log(
    `${item.profile} top scripts:`,
    item.summary.resources
      .map((resource) => `${resource.name} ${Math.round(resource.bytes / 1024)}kB`)
      .join(", "),
  );
}
console.log("wrote docs/performance/landing-render.json");
