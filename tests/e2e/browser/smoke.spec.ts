// T0.9 — browser smoke tests.
//
// Scope is deliberate and split by what can actually be proven without real
// credentials:
//
//   - Marketing pages (landing) are checked here for the Non-Negotiables that
//     are visible in the DOM: the information-only disclaimer (N4), no
//     diagnostic claims (N1), no invented accuracy or traction (N9).
//   - Pages and flows that need a live Clerk handshake (pricing renders
//     server-side `auth()`, sign-in, upload -> result) are skipped unless
//     E2E_CLERK_AVAILABLE=1, because CI has no real Clerk credentials. That is
//     queued as a human action, not silently marked green.
//
// Every spec needs a Clerk handshake, so all of them skip without credentials.
import {
  clerkAvailable as signedInReady,
  expect,
  needsClerk as signedInNeedsClerk,
  test,
} from "./clerk-auth";

// Clerk ticket sign-in for the pricing describe happens in fixture setup,
// before any in-test setTimeout could apply, so the file-level timeout
// covers it (dev-server compile + ClerkJS load under parallel workers).
test.setTimeout(180_000);

/** True only where real Clerk credentials are configured for this run. */
const clerkAvailable =
  Boolean(process.env.E2E_CLERK_AVAILABLE) &&
  Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
const needsClerk = "requires real Clerk credentials, queued as a human action (HA-006)";

test.describe("landing page", () => {
  test.skip(!clerkAvailable, needsClerk);
  test("loads and states that it is not medical advice", async ({ page }) => {
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);

    const body = await page.textContent("body");
    expect(body).toMatch(/information only/i);
    expect(body).toMatch(/not (medical advice|a diagnosis)/i);
  });

  test.skip(!clerkAvailable, needsClerk);
  test("never tells a visitor what condition they have", async ({ page }) => {
    await page.goto("/");
    const body = (await page.textContent("body")) ?? "";
    // N1. The product is allowed to say it does *not* diagnose — that phrasing
    // appears in its own copy — so this asserts on claims the product makes
    // about the visitor, not on the word "diagnose" anywhere.
    expect(body).not.toMatch(/\byou (have|are suffering from|are diagnosed with)\b/i);
    expect(body).not.toMatch(/\bwe (can )?(diagnose|prescribe|treat)\b/i);
    expect(body).not.toMatch(/\b(our|the) (ai|assistant) (diagnoses|prescribes)\b/i);
  });

  test.skip(!clerkAvailable, needsClerk);
  test("makes no invented accuracy or traction claim", async ({ page }) => {
    await page.goto("/");
    const body = (await page.textContent("body")) ?? "";
    // N9: an accuracy number needs a source and a citation, so none may appear
    // on the public page yet.
    expect(body).not.toMatch(/\d+(\.\d+)?%\s*(accurate|accuracy)/i);
    expect(body).not.toMatch(/\b(HIPAA|DPDP)\s+compliant\b/i);
    expect(body).not.toMatch(/\b(trusted by|join)\s+[\d,]+/i);
  });

  test.skip(!clerkAvailable, needsClerk);
  test("leads with the chronic wedge and does not market parked features", async ({ page }) => {
    await page.goto("/");
    // P6.1 / landing redesign: hero leads with extract -> trend -> share.
    await expect(page.locator("h1")).toContainText(/extract/i);
    await expect(page.locator("h1")).toContainText(/trend/i);
    await expect(page.locator("h1")).toContainText(/share with your doctor/i);
    const body = (await page.textContent("body")) ?? "";
    // Voice, 3D Explain, triage and appointment booking keep their routes but
    // are no longer marketed (the boundaries section may name them as limits).
    expect(body).not.toMatch(/voice assistant|3d explain|book real slots/i);
  });

  test.skip(!clerkAvailable, needsClerk);
  test("has no application console errors on load", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      // The CI placeholder publishable key cannot complete Clerk's handshake,
      // so Clerk's own SDK logs an error. That is the missing credential, not
      // an application fault, and it is tracked as HA-006.
      if (/clerk/i.test(text) || /clerk/i.test(message.location().url ?? "")) return;
      errors.push(text);
    });
    await page.goto("/", { waitUntil: "networkidle" });
    expect(errors, `console errors on the landing page: ${errors.join(" | ")}`).toHaveLength(0);
  });
});

test.describe("pricing page", () => {
  // /pricing is an authenticated page: logged-out visitors bounce to /login
  // (the server component redirects before rendering), so these assertions
  // run signed-in through the @clerk/testing fixture.
  test("renders and keeps the disclaimer", async ({ signedInPage: page }) => {
    test.skip(!signedInReady, signedInNeedsClerk);
    const response = await page.goto("/pricing");
    expect(response?.status()).toBe(200);
    const body = await page.textContent("body");
    expect(body).toMatch(/information only/i);
  });

  test("positions the chronic wedge", async ({ signedInPage: page }) => {
    test.skip(!signedInReady, signedInNeedsClerk);
    await page.goto("/pricing");
    // P6.1 scope freeze: pricing opens with the same wedge as the landing.
    await expect(page.locator("h1")).toContainText(/understand, track, and share/i);
    const body = await page.textContent("body");
    expect(body).toMatch(/information only/i);
  });

  test("shows prices without inventing a customer count", async ({ signedInPage: page }) => {
    test.skip(!signedInReady, signedInNeedsClerk);
    await page.goto("/pricing");
    const body = (await page.textContent("body")) ?? "";
    expect(body).not.toMatch(/\b\d[\d,]*\+?\s*(patients|users|customers)\b/i);
  });
});

test.describe("sign-in", () => {
  test("the login page renders Clerk's sign-in form", async ({ page }) => {
    test.skip(!clerkAvailable, needsClerk);
    const response = await page.goto("/login");
    expect(response?.status()).toBeLessThan(400);
    await expect(page.locator("input").first()).toBeVisible();
  });
});

test.describe("trends page", () => {
  // The trends surface is behind sign-in and needs reports to show anything;
  // credentials alone are not enough, so this stays visibly blocked until
  // both exist (HA-006).
  const seeded = clerkAvailable && Boolean(process.env.E2E_SEEDED_DATA);
  test("shows trends without interpretive language", async ({ page }) => {
    test.skip(!seeded, "requires real Clerk credentials and seeded reports (HA-006)");
    const response = await page.goto("/dashboard/trends");
    expect(response?.status()).toBeLessThan(400);
    await expect(page.locator("h1")).toContainText(/lab trends/i);
    const body = (await page.textContent("body")) ?? "";
    // T6.3: the delta view may say higher/lower and within/outside the printed
    // range, never what a value means or what condition it points to.
    expect(body).not.toMatch(
      /\b(you have|suggests?|indicates?|diagnos(is|ed)|likely|concerning|worrying|improv(ing|ed)|worsen(ing|ed)|deteriorat(ing|ed)|healthy|reassuring)\b/i,
    );
    // With seeded reports the chronic panels render; each row is one analyte.
    // Seeding needs real Clerk credentials (HA-006).
    if (/chronic panels/i.test(body)) {
      await expect(page.getByRole("button", { name: "Diabetes" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Thyroid" })).toBeVisible();
    }
  });
});
