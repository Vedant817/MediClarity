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
import { gzipSync } from "node:zlib";

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
let url = arg("--url", "http://localhost:3101/");
const runs = Number(arg("--runs", "3"));

// --static serves the built landing HTML and its JS from .next, without the
// Next server or its middleware. Use it to measure the client render alone:
// with placeholder Clerk keys the middleware's handshake adds seconds to TTFB.
// Responses are gzip-compressed when the client accepts it, matching what
// the production Next server sends (the uncompressed variant overstated
// Slow-4G transfer costs; F-SU-182 measured both).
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
    const body = readFileSync(file);
    const headers = {
      "content-type": file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "text/html",
    };
    if ((request.headers["accept-encoding"] ?? "").includes("gzip")) {
      headers["content-encoding"] = "gzip";
      response.writeHead(200, headers);
      response.end(gzipSync(body));
      return;
    }
    response.writeHead(200, headers);
    response.end(body);
  });
  await new Promise((resolve) => staticServer.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${staticServer.address().port}/`;
}

const profiles = [
  { id: "desktop", viewport: { width: 1366, height: 768 }, cpu: 1 },
  { id: "low-end", viewport: { width: 390, height: 844 }, cpu: 4 },
  // Slow 4G (Lighthouse convention: 1.6 Mbps down, 750 Kbps up,
  // 150 ms RTT) on the mobile viewport with 4x CPU — measures how
  // the 434 KB JS payload behaves on a throttled connection. The
  // static loopback server makes TTFB meaningless here; transfer
  // time is the signal.
  {
    id: "slow4g",
    viewport: { width: 390, height: 844 },
    cpu: 4,
    network: {
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    },
  },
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
  if (profile.network) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: profile.network.latency,
      downloadThroughput: profile.network.downloadThroughput,
      uploadThroughput: profile.network.uploadThroughput,
    });
  }

  // Installed before any page script runs, so no long task or paint is missed.
  await page.addInitScript(() => {
    window.__renderMetrics = { lcp: null, fcp: null, longTasks: [], cls: 0, clickEvents: [] };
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
    // INP substrate: every click's processing duration. The harness
    // drives scripted clicks below (menu toggle + in-page anchors);
    // INP is reported as the worst interaction group's duration.
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === "click")
          window.__renderMetrics.clickEvents.push({
            startTime: entry.startTime,
            duration: entry.duration,
            interactionId: entry.interactionId ?? 0,
          });
    }).observe({ type: "event", buffered: true, durationThreshold: 0 });
  });

  await page.goto(url, { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(1000); // let the LCP candidate settle

  // Scripted interactions for INP: first wait for an idle moment so
  // clicks measure steady-state responsiveness, not clicks racing
  // hydration long tasks (field INP is dominated by post-load input).
  await page
    .evaluate(
      () =>
        new Promise((resolve) => requestIdleCallback(() => resolve(undefined), { timeout: 8000 })),
    )
    .catch(() => {});

  // Open the mobile menu when present (low-end viewport), then click
  // in-page anchors (no navigation). Each attempt is timeout-guarded;
  // hidden elements are skipped.
  for (const selector of [
    // Mobile menu toggle is a <summary> inside <details>, not a button.
    '[aria-label="Open menu"]',
    'a[href="#features"]',
    'a[href="#pricing"]',
    'a[href="#product"]',
    "header button",
    // Second toggle (hi->en): separates Devanagari-shaping cost from
    // generic re-render/backlog cost in the per-attempt debug output.
    "header button",
  ]) {
    try {
      // :visible matters on mobile: the same href exists in the hidden
      // desktop nav (first in DOM) and in the open mobile menu.
      const locator = page.locator(`${selector}:visible`).first();
      if (await locator.isVisible()) {
        // Generous timeout: under 4x CPU throttling Playwright's
        // actionability polls can exceed a couple of seconds.
        await locator.click({ timeout: 9000 });
      }
    } catch {
      // not visible/actionable in this profile — skip
    }
    await page.waitForTimeout(600);
    if (process.argv.includes("--debug")) {
      const seen = await page.evaluate(() =>
        window.__renderMetrics.clickEvents.map((e) => Math.round(e.duration)),
      );
      console.log(`[debug ${profile.id}] after ${selector}:`, JSON.stringify(seen));
    }
  }
  await page.waitForTimeout(500); // let the last interaction finish
  if (process.argv.includes("--debug")) {
    const dbg = await page.evaluate(() => ({
      clicks: window.__renderMetrics.clickEvents.length,
      durations: window.__renderMetrics.clickEvents.map((e) => Math.round(e.duration)),
      clickStarts: window.__renderMetrics.clickEvents.map((e) => Math.round(e.startTime)),
      longTasks: window.__renderMetrics.longTasks.map((t) => ({
        start: Math.round(t.start),
        duration: Math.round(t.duration),
      })),
    }));
    console.log(`[debug ${profile.id}]`, JSON.stringify(dbg));
  }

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
    const { lcp, fcp, longTasks, cls, clickEvents } = window.__renderMetrics;
    // Lab INP proxy: worst interaction duration (grouped by
    // interactionId; ungrouped clicks each count on their own).
    const byInteraction = new Map();
    for (const e of clickEvents) {
      const key = e.interactionId || `${e.startTime}`;
      byInteraction.set(key, Math.max(byInteraction.get(key) ?? 0, e.duration));
    }
    const inp = byInteraction.size ? Math.max(...byInteraction.values()) : null;
    // Total blocking time: the standard FCP-to-interactive sum. The idle
    // moment above stands in for interactive (there is no TTI entry).
    const tbt = longTasks
      .filter((task) => task.start >= (fcp ?? 0))
      .reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0);
    return {
      lcp,
      fcp,
      cls,
      inp,
      inpSamples: clickEvents.length,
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
    "inp",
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
  summary.inpSamples = runsForProfile[0].inpSamples;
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
    "INP ms": item.summary.inp == null ? null : Math.round(item.summary.inp),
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
