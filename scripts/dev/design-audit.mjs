// Design audit: measurable UI-quality checks on a running page.
//
//   node scripts/dev/design-audit.mjs <url>
//
// Checks, per viewport (desktop 1366x900, mobile 390x844):
//   - horizontal overflow
//   - interactive tap targets smaller than 40px on mobile
//   - text smaller than 12px
//   - WCAG AA contrast for text against its effective background
//   - exactly one h1, no skipped heading levels
//   - images without alt text
// Prints counts and the worst offenders; exits 1 if anything fails.

import { chromium } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

let url = process.argv[2];
if (!url) {
  console.error("usage: node scripts/dev/design-audit.mjs <url> [--static]");
  process.exit(1);
}

// --static serves the built landing HTML and its JS from .next, without the
// Next server. Use it when placeholder Clerk keys break the middleware
// handshake (HA-006): the rendered DOM and CSS are identical.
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

const browser = await chromium.launch();
let failures = 0;

for (const [name, viewport] of [
  ["desktop", { width: 1366, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
]) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(200);

  const report = await page.evaluate((isMobile) => {
    const issues = { overflow: [], tap: [], tinyText: [], contrast: [], headings: [], images: [] };

    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    const describe = (element) =>
      `<${element.tagName.toLowerCase()}${
        element.id ? `#${element.id}` : ""
      }${element.className && typeof element.className === "string" ? `.${element.className.split(/\s+/).slice(0, 2).join(".")}` : ""}> "${(element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;

    // 1. Horizontal overflow.
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) {
      issues.overflow.push(
        `page scrolls horizontally: ${document.documentElement.scrollWidth} > ${document.documentElement.clientWidth}`,
      );
      for (const element of document.querySelectorAll("body *")) {
        const rect = element.getBoundingClientRect();
        if (rect.right > window.innerWidth + 1 && visible(element)) {
          issues.overflow.push(`${describe(element)} right=${Math.round(rect.right)}`);
          if (issues.overflow.length > 8) break;
        }
      }
    }

    // 2. Tap targets (mobile only).
    if (isMobile) {
      for (const element of document.querySelectorAll(
        "a, button, [role=button], input, select, textarea",
      )) {
        if (!visible(element)) continue;
        const rect = element.getBoundingClientRect();
        // A visually-hidden skip link is 1x1 until focused, by design.
        if (rect.width <= 1 || rect.height <= 1) continue;
        if (rect.width < 40 || rect.height < 40) {
          issues.tap.push(
            `${describe(element)} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
          );
        }
      }
    }

    // 3. Tiny text.
    for (const element of document.querySelectorAll("body *")) {
      if (!visible(element)) continue;
      const hasOwnText = [...element.childNodes].some(
        (node) => node.nodeType === 3 && node.textContent.trim(),
      );
      if (!hasOwnText) continue;
      const size = parseFloat(getComputedStyle(element).fontSize);
      if (size < 12) issues.tinyText.push(`${describe(element)} ${size}px`);
    }

    // 4. Contrast (WCAG AA).
    const parseColor = (value) => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (!match) return null;
      const [r, g, b, a = 1] = match[1].split(",").map((part) => parseFloat(part));
      return { r, g, b, a };
    };
    const luminance = ({ r, g, b }) => {
      const channel = (value) => {
        const v = value / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrast = (a, b) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const backgroundOf = (element) => {
      let node = element;
      while (node) {
        const style = getComputedStyle(node);
        if (style.backgroundImage !== "none") return null; // cannot judge
        const color = parseColor(style.backgroundColor);
        if (color && color.a > 0.5) return color;
        node = node.parentElement;
      }
      return { r: 255, g: 255, b: 255, a: 1 };
    };
    for (const element of document.querySelectorAll("body *")) {
      if (!visible(element)) continue;
      const hasOwnText = [...element.childNodes].some(
        (node) => node.nodeType === 3 && node.textContent.trim(),
      );
      if (!hasOwnText) continue;
      const style = getComputedStyle(element);
      const foreground = parseColor(style.color);
      const background = backgroundOf(element);
      if (!foreground || !background) continue;
      const size = parseFloat(style.fontSize);
      const weight = parseInt(style.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const ratio = contrast(foreground, background);
      if (ratio < (large ? 3 : 4.5)) {
        issues.contrast.push(`${describe(element)} ratio=${ratio.toFixed(2)} ${size}px`);
      }
    }

    // 5. Heading structure.
    const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((heading) => ({
      level: Number(heading.tagName[1]),
      text: heading.textContent.trim().replace(/\s+/g, " ").slice(0, 40),
    }));
    const h1s = headings.filter((heading) => heading.level === 1);
    if (h1s.length !== 1) issues.headings.push(`expected one h1, found ${h1s.length}`);
    let previous = 0;
    for (const heading of headings) {
      if (previous && heading.level > previous + 1) {
        issues.headings.push(`h${previous} -> h${heading.level}: "${heading.text}"`);
      }
      previous = heading.level;
    }

    // 6. Shape and palette consistency.
    const radii = new Map();
    const textColors = new Map();
    const backgroundColors = new Set();
    for (const element of document.querySelectorAll("body *")) {
      if (!visible(element)) continue;
      const style = getComputedStyle(element);
      if (style.borderTopLeftRadius !== "0px") {
        radii.set(style.borderTopLeftRadius, (radii.get(style.borderTopLeftRadius) ?? 0) + 1);
      }
      const hasText = [...element.childNodes].some(
        (node) => node.nodeType === 3 && node.textContent.trim(),
      );
      if (hasText && !textColors.has(style.color)) {
        textColors.set(style.color, describe(element));
      }
      if (style.backgroundColor !== "rgba(0, 0, 0, 0)") {
        backgroundColors.add(style.backgroundColor);
      }
    }
    issues.radii = [...radii.keys()].sort();
    issues.textColors = [...textColors]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([color, example]) => `${color}  ${example}`);
    issues.backgroundColors = [...backgroundColors].sort();

    // 7. Images without alt.
    for (const image of document.querySelectorAll("img")) {
      if (!image.hasAttribute("alt")) issues.images.push(image.src.slice(0, 80));
    }

    return Object.fromEntries(
      Object.entries(issues).map(([key, value]) => [key, [...new Set(value)]]),
    );
  }, name === "mobile");

  // Keyboard focus: every reachable control must show something.
  if (name === "desktop") {
    report.focus = [];
    const seen = new Set();
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const element = document.activeElement;
        if (!element || element === document.body) return null;
        const style = getComputedStyle(element);
        const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
        const shadow = style.boxShadow && style.boxShadow !== "none";
        return {
          tag: element.tagName.toLowerCase(),
          text: (element.getAttribute("aria-label") ?? element.textContent ?? "")
            .trim()
            .replace(/\s+/g, " ")
            .slice(0, 40),
          visible: Boolean(outline || shadow),
          detail: `outline=${style.outlineStyle} ${style.outlineWidth} shadow=${shadow ? "yes" : "none"}`,
        };
      });
      if (!info) continue;
      const key = `${info.tag}|${info.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!info.visible) report.focus.push(`${info.tag} "${info.text}" ${info.detail}`);
    }
  }

  // Interaction: on mobile, a header disclosure must actually reveal links.
  if (name === "mobile") {
    report.menu = [];
    const details = page.locator("header details");
    if ((await details.count()) > 0) {
      await details.locator("summary").click();
      const visible = await details.locator("nav a:visible").count();
      if (visible === 0) report.menu.push("the mobile menu reveals no links");
      await details.locator("summary").click();
    } else {
      const visibleNavLinks = await page.locator("header nav a:visible").count();
      if (visibleNavLinks === 0) report.menu.push("no navigation on mobile");
    }
  }

  console.log(`\n== ${name} (${viewport.width}x${viewport.height})`);
  let failed = false;
  for (const [check, items] of Object.entries(report)) {
    if (check === "radii" || check === "textColors" || check === "backgroundColors") {
      console.log(
        `  ${check}: ${items.length} distinct${items.length <= 12 ? ` (${items.join(", ")})` : ""}`,
      );
      continue;
    }
    if (items.length === 0) continue;
    failed = true;
    failures += items.length;
    console.log(`  ${check}: ${items.length}`);
    for (const item of items.slice(0, 8)) console.log(`    - ${item}`);
  }
  if (!failed) console.log("  all checks pass");
  await context.close();
}

await browser.close();
staticServer?.close();
process.exit(failures > 0 ? 1 : 0);
