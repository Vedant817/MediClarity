// Suite 9 accessibility (Goal 4/7): axe-core over signed-out routes and
// the signed-in dashboard, WCAG 2.2 AA tags, serious/critical gate = 0.
// Keyboard journey: header controls reachable and focus never lost.
//
// Skips cleanly without Clerk dev credentials (HA-006), like the other
// browser specs. Run: npm run test:e2e -- a11y.spec.ts
import AxeBuilder from "@axe-core/playwright";

import {
  clerkAvailable as signedInReady,
  expect,
  needsClerk as signedInNeedsClerk,
  test,
} from "./clerk-auth";
import { clerkAvailable, needsClerk } from "./clerk-auth";

test.setTimeout(180_000);

const SIGNED_OUT_ROUTES = ["/", "/privacy", "/terms", "/contact"];

async function expectNoSeriousAxe(page: import("@playwright/test").Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    blocking,
    `${label} serious/critical axe violations: ${blocking
      .map((v) => `${v.id} (${v.nodes.length} nodes)`)
      .join(", ")}`,
  ).toHaveLength(0);
  return results;
}

for (const route of SIGNED_OUT_ROUTES) {
  test.describe(`signed-out ${route}`, () => {
    test.skip(!clerkAvailable, needsClerk);
    test("has no serious/critical axe violations (WCAG 2.2 AA)", async ({ page }) => {
      const response = await page.goto(route, { waitUntil: "networkidle" });
      expect(response?.status()).toBeLessThan(400);
      await expectNoSeriousAxe(page, route);
    });
  });
}

test.describe("keyboard journey (landing)", () => {
  test.skip(!clerkAvailable, needsClerk);
  test("tab reaches interactive header controls and focus is never lost", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    const seen = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press("Tab");
      const desc = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return "BODY";
        const role =
          el.getAttribute("role") ??
          (el instanceof HTMLAnchorElement
            ? "link"
            : el instanceof HTMLButtonElement
              ? "button"
              : el instanceof HTMLInputElement
                ? "input"
                : el.tagName.toLowerCase());
        return `${role}:${(el.textContent ?? "").trim().slice(0, 24)}`;
      });
      seen.add(desc);
    }
    // Focus must land on real controls, never fall back to <body>
    // mid-journey, and must reach at least 3 distinct interactive
    // targets (a focus trap cycling one or two controls fails this).
    expect([...seen].filter((s) => s === "BODY").length).toBe(0);
    const interactive = [...seen].filter((x) => x.startsWith("link:") || x.startsWith("button:"));
    expect(interactive.length).toBeGreaterThanOrEqual(3);
  });
});

test.describe("screen-reader proxy (aria snapshot, Suite 9)", () => {
  test.skip(!clerkAvailable, needsClerk);
  test("landing exposes landmarks, a heading, and named controls", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    const snapshot = await page.locator("body").ariaSnapshot();
    expect(snapshot).toMatch(/- banner:/);
    expect(snapshot).toMatch(/- main:/);
    expect(snapshot).toMatch(/- heading .*level=1/);
    const unnamed = snapshot
      .split("\n")
      .filter((line) => /^\s*- (link|button)($|\s|\[)/.test(line) && !line.includes('"'));
    expect(unnamed, `unnamed interactive elements:\n${unnamed.join("\n")}`).toHaveLength(0);
  });
});

test.describe("large-text mode (Suite 9)", () => {
  test.skip(!clerkAvailable, needsClerk);
  test("landing stays axe-clean with no horizontal overflow at large text", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.evaluate(() => {
      localStorage.setItem("mediclarity-text-size", "large");
      document.documentElement.dataset.textSize = "large";
    });
    await page.reload({ waitUntil: "networkidle" });
    const overflow = await page.evaluate(() => {
      const el = document.scrollingElement;
      return el ? el.scrollWidth - el.clientWidth : 0;
    });
    expect(overflow).toBeLessThanOrEqual(1);
    await expectNoSeriousAxe(page, "/ large-text");
  });
});

test.describe("signed-in dashboard", () => {
  test("has no serious/critical axe violations (WCAG 2.2 AA)", async ({ signedInPage: page }) => {
    test.skip(!signedInReady, signedInNeedsClerk);
    const response = await page.goto("/dashboard", { waitUntil: "networkidle" });
    expect(response?.status()).toBeLessThan(400);
    await expectNoSeriousAxe(page, "/dashboard");
  });

  test("dashboard exposes main landmark and named controls (aria snapshot)", async ({
    signedInPage: page,
  }) => {
    test.skip(!signedInReady, signedInNeedsClerk);
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    const snapshot = await page.locator("body").ariaSnapshot();
    expect(snapshot).toMatch(/- main:/);
    expect(snapshot).toMatch(/- heading .*level=1/);
    const unnamed = snapshot
      .split("\n")
      .filter((line) => /^\s*- (link|button)($|\s|\[)/.test(line) && !line.includes('"'));
    expect(unnamed, `unnamed interactive elements:\n${unnamed.join("\n")}`).toHaveLength(0);
  });

  test("large-text dashboard stays axe-clean with no horizontal overflow", async ({
    signedInPage: page,
  }) => {
    test.skip(!signedInReady, signedInNeedsClerk);
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    await page.evaluate(() => {
      localStorage.setItem("mediclarity-text-size", "large");
      document.documentElement.dataset.textSize = "large";
    });
    await page.reload({ waitUntil: "networkidle" });
    const overflow = await page.evaluate(() => {
      const el = document.scrollingElement;
      return el ? el.scrollWidth - el.clientWidth : 0;
    });
    expect(overflow).toBeLessThanOrEqual(1);
    await expectNoSeriousAxe(page, "/dashboard large-text");
  });
});
