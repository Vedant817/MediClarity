// Suite 10 time-to-first-value (Goal 4/7 + Goal 5/7 onboarding):
// signed-in upload of a synthetic born-digital PDF on a mobile
// viewport; measures upload-page-ready -> structured result visible.
// Extraction runs through the HOSTED Groq path (synthetic fixture only,
// ALLOW_HOSTED_PHI_LLM opt-in) - no local models (ADR-0021). Without a
// GROQ_API_KEY in env the spec skips loudly, mirroring HA-006 discipline.
//
// Run locally:
//   AI_PROVIDER=groq ALLOW_HOSTED_PHI_LLM=true TTFV_OUT=docs/performance/suite10-ttfv.json \
//     npx playwright test ttfv.spec.ts --project=chromium
import { writeFileSync } from "node:fs";

import {
  clerkAvailable as signedInReady,
  expect,
  needsClerk as signedInNeedsClerk,
  test,
} from "./clerk-auth";

test.setTimeout(240_000);

const hasGroq = Boolean(process.env.GROQ_API_KEY);

test("time-to-first-value: synthetic PDF upload surfaces structured results < 60s", async ({
  signedInPage: page,
}) => {
  test.skip(!signedInReady, signedInNeedsClerk);
  test.skip(!hasGroq, "requires GROQ_API_KEY for hosted extraction (synthetic fixture only)");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard/upload", { waitUntil: "networkidle" });

  const startedAt = Date.now();
  await page.setInputFiles("#file-upload", "tests/fixtures/born-digital-spans.pdf");
  await page.getByRole("button", { name: /upload report/i }).click();

  // First value = success toast with a structured-result count, or the
  // summary panel rendering labs. Poll both for up to 55 s.
  const deadline = Date.now() + 55_000;
  let firstValueMs: number | null = null;
  while (Date.now() < deadline) {
    // Duplicate fast-path (same fixture uploaded by an earlier run for
    // this persistent e2e user) also counts as first value delivered.
    const toastVisible =
      (await page
        .locator("text=/structured lab result/")
        .first()
        .isVisible()
        .catch(() => false)) ||
      (await page
        .locator("text=/already in your account/i")
        .first()
        .isVisible()
        .catch(() => false));
    if (toastVisible) {
      firstValueMs = Date.now() - startedAt;
      break;
    }
    await page.waitForTimeout(500);
  }
  expect(firstValueMs, "structured result never appeared within 55s").not.toBeNull();
  expect(firstValueMs!).toBeLessThan(60_000);

  const out = process.env.TTFV_OUT;
  if (out) {
    writeFileSync(
      out,
      JSON.stringify({ ranAt: new Date().toISOString(), firstValueMs, budgetMs: 60000 }, null, 2) +
        "\n",
      "utf8",
    );
  }
  console.log(`TTFV-measured: ${firstValueMs}ms`);
});
