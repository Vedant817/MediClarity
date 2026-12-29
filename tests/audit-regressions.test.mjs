// Deep-audit regression checks (2026-12-29): lock down blocker fixes across
// share verification cookie scoping, translate disclaimers, Lab API disclaimers,
// OCR retirement, retention handling, chunk index validation, Razorpay status
// mapping, mobile read-only voice preflight, and worker safety.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { razorpayStatus } from "../src/lib/billing/razorpay.ts";
import { hasValidVisionImageMagic } from "../src/lib/voice-vision.ts";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("B1: share verify sets unlock cookie with Path=/ so /api/share/[token] receives it", () => {
  const src = read("src/app/api/share/verify/route.ts");
  assert.match(src, /Path=\//);
  assert.doesNotMatch(src, /Path=\/share\/\$\{token\}/);
});

test("B2: Razorpay webhook connects DB before retry claim", () => {
  const src = read("src/app/api/webhooks/razorpay/route.ts");
  const connectIdx = src.indexOf("await connectDB()");
  const claimIdx = src.indexOf("await claimWebhookEventForRetry(");
  assert.ok(connectIdx > 0 && claimIdx > 0 && connectIdx < claimIdx);
});

test("B3: retention purge tolerates already-deleted storage objects ('not found')", () => {
  const src = read("src/lib/retention.ts");
  assert.match(src, /"not found"/);
});

test("B7: translate route always enforces disclaimer after restoring clinical tokens", () => {
  const src = read("src/app/api/translate/route.ts");
  const restoreIdx = src.indexOf("restoreAndVerifyClinicalTokens(");
  const disclaimerIdx = src.indexOf('ensureDisclaimer(restored, "chat")');
  assert.ok(restoreIdx > 0 && disclaimerIdx > restoreIdx);
});

test("B8: chunk upload validates strict integer index and updates received atomically", () => {
  const src = read("src/app/api/uploads/sessions/[id]/chunks/[index]/route.ts");
  assert.match(src, /\^\\d\+\$/);
  assert.match(src, /\$addToSet/);
});

test("B9: unowned /api/ocr route is retired with 410 Gone after auth check", () => {
  const src = read("src/app/api/ocr/route.ts");
  assert.match(src, /auth\(\)/);
  assert.match(src, /ENDPOINT_RETIRED/);
  assert.match(src, /status:\s*410/);
});

test("B10: Lab API separates auth from quota increment and attaches disclaimers", () => {
  const apiKeys = read("src/lib/api-keys.ts");
  assert.match(apiKeys, /export async function authenticateApiKey/);
  assert.match(apiKeys, /export async function consumeApiKeyQuota/);

  const pollRoute = read("src/app/api/v1/jobs/[id]/route.ts");
  assert.match(pollRoute, /authenticateApiKey/);
  assert.doesNotMatch(pollRoute, /authenticateAndMeterApiKey/);

  const structureRoute = read("src/app/api/v1/structure/route.ts");
  assert.match(structureRoute, /aiDisclaimer\("api"\)/);
  assert.match(structureRoute, /refundAiBudget/);

  const labJobs = read("src/lib/lab-jobs.ts");
  assert.match(labJobs, /aiDisclaimer\("api"\)/);
  assert.match(labJobs, /refundAiBudget/);
});

test("Razorpay 'authenticated' state maps to 'incomplete', not 'active'", () => {
  assert.equal(razorpayStatus("active"), "active");
  assert.equal(razorpayStatus("authenticated"), "incomplete");
  assert.equal(razorpayStatus("created"), "incomplete");
  assert.equal(razorpayStatus("pending"), "incomplete");
  assert.equal(razorpayStatus("halted"), "past_due");
  assert.equal(razorpayStatus("cancelled"), "canceled");
});

test("Web BillingButton passes currency and reports opens /api/reports/[id]/file", () => {
  const billingBtn = read("src/components/BillingButton.tsx");
  assert.match(billingBtn, /currency/);

  const reportsPage = read("src/app/(app)/dashboard/reports/page.tsx");
  assert.match(
    reportsPage,
    /\/api\/reports\/\$\{encodeURIComponent\(selectedReport\._id\)\}\/file/,
  );
  assert.doesNotMatch(reportsPage, /href=\{selectedReport\.fileUrl\}/);
});

test("Mobile VoiceScreen uses read-only GET /api/voice/session (no lease leak)", () => {
  const care = read("mobile/src/screens/Care.tsx");
  assert.match(care, /api\.get<[^>]+>\("\/api\/voice\/session"\)/);
  assert.doesNotMatch(care, /api\.post<[^>]*>\("\/api\/voice\/session"/);

  const settings = read("mobile/src/screens/Settings.tsx");
  assert.match(settings, /\/api\/account\/export\?summary=1/);
});

test("Lab brand logos proxy through same-origin without widening CSP img-src", () => {
  const nextCfg = read("next.config.ts");
  const imgSrcLine = nextCfg.split("\n").find((l) => l.includes("img-src")) ?? "";
  assert.ok(imgSrcLine.length > 0);
  assert.ok(!/img-src[^"]*https:\s/.test(imgSrcLine));
  assert.ok(
    hasValidVisionImageMagic(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
    ) === "image/png",
  );
  assert.match(
    read("src/app/share/[token]/page.tsx"),
    /\/api\/share\/\$\{encodeURIComponent\(token\)\}\/logo/,
  );
  assert.match(read("src/app/(app)/dashboard/lab-brand/page.tsx"), /\/api\/lab-brand\/logo/);
});

test("Cloudflare voice worker avoids double-space 'this is' bypass and logs no ?token URLs", () => {
  const safety = read("cloudflare/voice-agent/src/voice-safety.ts");
  assert.doesNotMatch(safety, /this is  /);
  const wrangler = read("cloudflare/voice-agent/wrangler.jsonc");
  assert.match(wrangler, /"invocation_logs"\s*:\s*false/);
});

test("Web LiveCameraVoice imports speech timing from @/lib/speech-timing", () => {
  const live = read("src/components/voice/LiveCameraVoice.tsx");
  assert.match(live, /from "@\/lib\/speech-timing"/);
});

test("Lane C: logo proxies enforce sandbox CSP, rate limiting, try/catch, and share cache headers", () => {
  const proxy = read("src/lib/brand-logo-proxy.ts");
  assert.match(proxy, /from "@\/lib\/image-magic"/);
  assert.match(proxy, /"Content-Security-Policy":\s*"sandbox"/);
  assert.match(proxy, /"X-Content-Type-Options":\s*"nosniff"/);

  const shareLogo = read("src/app/api/share/[token]/logo/route.ts");
  assert.match(shareLogo, /rateLimit\(/);
  assert.match(shareLogo, /tokenHash/);
  assert.match(shareLogo, /try\s*\{/);
  assert.match(shareLogo, /catch\s*\{[\s\S]*status:\s*503/);
  assert.match(shareLogo, /private, max-age=300/);
  assert.match(shareLogo, /"Vary",\s*"Cookie"/);

  const labLogo = read("src/app/api/lab-brand/logo/route.ts");
  assert.match(labLogo, /rateLimit\(`lab-brand-logo:\$\{userId\}`/);
  assert.match(labLogo, /try\s*\{/);
  assert.match(labLogo, /catch\s*\{[\s\S]*status:\s*503/);
});

test("Lane C: Lab API checks idempotency before quota, refunds races, and scopes Stripe eventId", () => {
  const jobs = read("src/app/api/v1/jobs/route.ts");
  const existingIdx = jobs.indexOf(
    "apiJobs.findOne({ apiKeyId: authorization.apiKey._id, idempotencyKey })",
  );
  const consumeIdx = jobs.indexOf("consumeApiKeyQuota(authorization.apiKey._id)");
  assert.ok(existingIdx > 0 && consumeIdx > 0 && existingIdx < consumeIdx);
  assert.match(jobs, /\$inc:\s*\{\s*monthlyUsage:\s*-1\s*\}/);
  assert.match(jobs, /`\$\{authorization\.apiKey\._id\}:\$\{idempotencyKey\}`/);

  const structure = read("src/app/api/v1/structure/route.ts");
  assert.match(structure, /`\$\{authorization\.apiKey\._id\}:\$\{idempotencyKey\}`/);
  assert.doesNotMatch(structure, /normalizedVersion/);
  assert.match(structure, /normalizationVersion:\s*demo\.labs\[0\]\?\.normalization\.version/);
  assert.match(structure, /refundAiBudget\(authorization\.apiKey\.userId,\s*2,\s*budget\.month\)/);
  assert.match(structure, /let structuredDone = false/);
  assert.match(structure, /if \(!structuredDone\)/);

  const aiBudget = read("src/lib/ai-budget.ts");
  assert.match(aiBudget, /return\s*\{\s*month\s*\}/);
  assert.match(
    aiBudget,
    /export async function refundAiBudget\(\s*userId:\s*string,\s*units = 1,\s*month\?:\s*string/,
  );
});

test("Lane C: OpenFDA keeps literal +OR+ and escapes Lucene metacharacters", () => {
  const interactions = read("src/app/api/meds/interactions/route.ts");
  assert.match(interactions, /\+OR\+/);
  assert.match(interactions, /encodeURIComponent\(`"\$\{safeName\}"`\)/);
  assert.doesNotMatch(interactions, /encodeURIComponent\(\s*`\(openfda\.brand_name:/);
  assert.match(interactions, /replace\(/);
});

test("Lane C: chat safety early exits stay immediate and rate-limit only DB writes", () => {
  for (const rel of ["src/app/api/chat/route.ts", "src/app/api/chatbot/chat/route.ts"]) {
    const src = read(rel);
    const safetyBlockStart = src.indexOf("EMERGENCY_REPLY");
    const nextLimit = src.indexOf("rateLimit(", safetyBlockStart);
    const returnReply = src.indexOf("NextResponse.json({ reply: safeReply", safetyBlockStart);
    assert.ok(safetyBlockStart > 0 && nextLimit > safetyBlockStart && returnReply > nextLimit);
    assert.match(src.slice(safetyBlockStart, returnReply), /if \(persistLimit\.ok\)/);
    assert.doesNotMatch(src.slice(safetyBlockStart, returnReply), /status:\s*429/);
  }
});

test("Lane C: >4 MB report redirect checks MIME before 302, CSP allows S3 origin via serverEnv, scheduler slices messages", () => {
  const fileRoute = read("src/app/api/reports/[id]/file/route.ts");
  const redirectIdx = fileRoute.indexOf("NextResponse.redirect(signed");
  const secondRedirectIdx = fileRoute.indexOf("NextResponse.redirect(signed", redirectIdx + 1);
  assert.ok(redirectIdx > 0 && secondRedirectIdx > redirectIdx);
  assert.match(fileRoute.slice(0, redirectIdx), /safeMimeTypes\.has\(upstreamBaseMime\)/);
  assert.match(fileRoute.slice(redirectIdx, secondRedirectIdx), /safeMimeTypes\.has\(baseMime\)/);

  const nextCfg = read("next.config.ts");
  assert.match(nextCfg, /serverEnv\.S3_ENDPOINT/);
  assert.doesNotMatch(nextCfg, /process\.env\.S3_ENDPOINT/);

  const scheduler = read("src/app/api/appointment/scheduler/route.ts");
  assert.match(scheduler, /\$slice:\s*-200/);
  assert.doesNotMatch(scheduler, /conversation\.save\(\)/);
});

test("Lane C: stripe-events grants credits only when payment_status is paid, checkout blocks any active/trialing plan", () => {
  const stripeEvents = read("src/lib/stripe-events.ts");
  const creditsBranchStart = stripeEvents.indexOf('session.metadata?.kind === "credits"');
  const grantCall = stripeEvents.indexOf("deps.grantCredits({", creditsBranchStart);
  assert.ok(creditsBranchStart > 0 && grantCall > creditsBranchStart);
  assert.match(
    stripeEvents.slice(creditsBranchStart, grantCall),
    /session\.payment_status === "paid"/,
  );

  const checkout = read("src/app/api/billing/checkout/route.ts");
  assert.match(checkout, /existing\.status === "active" \|\| existing\.status === "trialing"/);
  assert.doesNotMatch(checkout, /existing\.plan === plan/);
});
