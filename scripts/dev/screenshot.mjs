// Visual QA: screenshot a page at desktop and mobile widths.
//
//   node scripts/dev/screenshot.mjs <url> <out-prefix> [--full]
//
// Writes <prefix>-desktop.png and <prefix>-mobile.png. Uses the Playwright
// Chromium that the e2e suite already installs; no credentials are needed for
// public pages.

import { chromium } from "@playwright/test";

const [url, prefix = "screenshot"] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const fullPage = process.argv.includes("--full");
if (!url) {
  console.error("usage: node scripts/dev/screenshot.mjs <url> <out-prefix> [--full]");
  process.exit(1);
}

const browser = await chromium.launch();
for (const [name, viewport] of [
  ["desktop", { width: 1366, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
]) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(300);
  const out = `${prefix}-${name}.png`;
  await page.screenshot({ path: out, fullPage });
  console.log(`wrote ${out}`);
  await context.close();
}
await browser.close();
