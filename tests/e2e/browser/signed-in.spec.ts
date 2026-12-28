// Signed-in browser journey against the Clerk dev instance (HA-006 path).
//
// Uses @clerk/testing testing tokens + a synthetic dev-instance user created
// in global setup — never an application auth bypass (see
// tests/e2e/bypass-safety.test.mjs). Without usable dev keys every test here
// skips visibly with exit 0; it never reports green without running.
//
// The vitals test installs PerformanceObservers before navigating and prints
// one `WEB_VITALS_JSON {...}` line (LCP, CLS, INP when the headless browser
// reports event-timing entries, otherwise long-task proxies) for the
// orchestrator to transcribe into BENCHMARKS.md.
import { clerkAvailable, expect, needsClerk, test } from "./clerk-auth";

// Clerk ticket sign-in happens in fixture setup, before any in-test
// setTimeout could apply, so the file-level timeout covers it.
test.setTimeout(180_000);

interface E2eVitalsState {
  lcp: number | null;
  cls: number;
  longTasksMs: number[];
  events: Array<{ name: string; duration: number }>;
}

const DETAIL_TIMEOUT = 60_000;

test.describe("signed-in dashboard", () => {
  test("loads for a signed-in user and keeps the information-only notice", async ({
    signedInPage: page,
  }) => {
    test.skip(!clerkAvailable, needsClerk);
    test.setTimeout(180_000);

    const response = await page.goto("/dashboard", {
      waitUntil: "domcontentloaded",
      timeout: DETAIL_TIMEOUT,
    });
    expect(response?.status()).toBeLessThan(400);
    expect(page.url()).toMatch(/\/dashboard$/);
    await expect(page.locator("h1")).toContainText(/Health Dashboard/i, {
      timeout: DETAIL_TIMEOUT,
    });

    const body = (await page.textContent("body")) ?? "";
    expect(body).toMatch(/welcome back/i);
    // N4: the signed-in home keeps the information-only disclaimer.
    expect(body).toMatch(/information only/i);
    expect(body).toMatch(/not medical advice/i);
  });

  test("navigates from the dashboard to reports and settings", async ({ signedInPage: page }) => {
    test.skip(!clerkAvailable, needsClerk);
    test.setTimeout(180_000);

    await page.goto("/dashboard", { waitUntil: "domcontentloaded", timeout: DETAIL_TIMEOUT });
    await expect(page.locator("h1")).toContainText(/Health Dashboard/i, {
      timeout: DETAIL_TIMEOUT,
    });

    await page.getByRole("link", { name: "Reports & sharing" }).first().click();
    await expect(page).toHaveURL(/\/dashboard\/reports$/, { timeout: DETAIL_TIMEOUT });
    await expect(page.locator("h1")).toContainText(/Previous Reports/i, {
      timeout: DETAIL_TIMEOUT,
    });

    const settingsLink = page.getByRole("link", { name: "Settings" }).first();
    if (!(await settingsLink.isVisible())) {
      await page.getByRole("button", { name: "More pages" }).click();
    }
    await settingsLink.click();
    await expect(page).toHaveURL(/\/dashboard\/settings$/, { timeout: DETAIL_TIMEOUT });
    await expect(page.locator("h1")).toContainText(/Settings/i, {
      timeout: DETAIL_TIMEOUT,
    });
  });

  test("reports Web Vitals on the signed-in dashboard", async ({ signedInPage: page }) => {
    test.skip(!clerkAvailable, needsClerk);
    test.setTimeout(180_000);

    // Observers must be installed before the dashboard document loads.
    await page.addInitScript(() => {
      type VitalsWindow = Window & { __e2eVitals?: E2eVitalsState };
      const w = window as VitalsWindow;
      w.__e2eVitals = { lcp: null, cls: 0, longTasksMs: [], events: [] };
      const observe = (type: string, callback: (list: PerformanceObserverEntryList) => void) => {
        try {
          new PerformanceObserver(callback).observe({ type, buffered: true });
        } catch {
          // Entry type unsupported in this browser build; proxy metrics remain.
        }
      };
      observe("largest-contentful-paint", (list) => {
        for (const entry of list.getEntries()) {
          if (w.__e2eVitals) w.__e2eVitals.lcp = entry.startTime;
        }
      });
      observe("layout-shift", (list) => {
        type LayoutShiftLike = PerformanceEntry & { value: number; hadRecentInput: boolean };
        for (const entry of list.getEntries()) {
          const shifted = entry as unknown as LayoutShiftLike;
          if (w.__e2eVitals && !shifted.hadRecentInput) w.__e2eVitals.cls += shifted.value;
        }
      });
      observe("longtask", (list) => {
        for (const entry of list.getEntries()) {
          w.__e2eVitals?.longTasksMs.push(entry.duration);
        }
      });
      observe("event", (list) => {
        for (const entry of list.getEntries()) {
          w.__e2eVitals?.events.push({ name: entry.name, duration: entry.duration });
        }
      });
    });

    await page.goto("/dashboard", { waitUntil: "domcontentloaded", timeout: DETAIL_TIMEOUT });
    await expect(page.locator("h1")).toContainText(/Health Dashboard/i, {
      timeout: DETAIL_TIMEOUT,
    });
    await page.waitForLoadState("networkidle", { timeout: DETAIL_TIMEOUT }).catch(() => undefined);

    // A real (trusted) input so event-timing/INP entries can be recorded;
    // headless builds that withhold them fall back to long-task proxies.
    await page.locator("h1").click();
    await page.waitForTimeout(750);

    const vitals = await page.evaluate(() => {
      type VitalsWindow = Window & { __e2eVitals?: E2eVitalsState };
      const state = (window as VitalsWindow).__e2eVitals;
      const lcpEntries = performance.getEntriesByType("largest-contentful-paint");
      const lastLcp = lcpEntries.length > 0 ? lcpEntries[lcpEntries.length - 1].startTime : null;
      const longTasks = state?.longTasksMs ?? [];
      const round = (value: number) => Math.round(value * 100) / 100;
      return {
        lcpMs: state?.lcp ?? lastLcp,
        cls: state ? round(state.cls) : null,
        inpMs:
          state && state.events.length > 0
            ? round(Math.max(...state.events.map((event) => event.duration)))
            : null,
        eventCount: state?.events.length ?? 0,
        longTaskCount: longTasks.length,
        longTaskTotalMs: round(longTasks.reduce((sum, duration) => sum + duration, 0)),
        longTaskMaxMs: longTasks.length > 0 ? round(Math.max(...longTasks)) : 0,
      };
    });

    console.log(`WEB_VITALS_JSON ${JSON.stringify({ url: page.url(), ...vitals })}`);
    test.info().annotations.push({
      type: "web-vitals",
      description: JSON.stringify(vitals),
    });

    expect(vitals.lcpMs, "LCP entry was recorded on the signed-in dashboard").not.toBeNull();
    expect(vitals.lcpMs).toBeGreaterThan(0);
    if (vitals.cls !== null) {
      // Tripwire (QA1 F4): desktop CLS measured 0.17 - assert headroom, not
      // the 0.1 "good" threshold, until the production-build baseline lands.
      // Mobile measured 0.48 (pre-existing, FINDINGS F-SU-14).
      const clsLimit = test.info().project.name === "mobile" ? 0.6 : 0.25;
      expect(vitals.cls).toBeLessThan(clsLimit);
    }
  });
});
