// P6 T2.9 -- security headers are configured for every route.
import test from "node:test";
import assert from "node:assert/strict";
import nextConfig from "../next.config.ts";

test("every route gets the baseline security headers", async () => {
  const rules = await nextConfig.headers();
  const global = rules.find((rule) => rule.source === "/:path*");
  assert.ok(global, "a global header rule exists");
  const byKey = new Map(global.headers.map((header) => [header.key, header.value]));

  assert.match(byKey.get("Content-Security-Policy"), /default-src 'self'/);
  assert.match(byKey.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.match(byKey.get("Content-Security-Policy"), /object-src 'none'/);
  assert.match(byKey.get("Content-Security-Policy"), /base-uri 'self'/);
  assert.ok(
    !/script-src[^;]*\s\*/.test(byKey.get("Content-Security-Policy")),
    "no wildcard script-src",
  );
  assert.match(byKey.get("Strict-Transport-Security"), /max-age=\d{7,}/);
  assert.equal(byKey.get("X-Content-Type-Options"), "nosniff");
  assert.equal(byKey.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.match(byKey.get("Permissions-Policy"), /microphone=\(\)/);
  assert.match(byKey.get("Permissions-Policy"), /camera=\(self\)/);
  assert.equal(byKey.get("Cross-Origin-Opener-Policy"), "same-origin-allow-popups");
});

test("share links are no-referrer and noindex; APIs are noindex", async () => {
  const rules = await nextConfig.headers();
  const ruleFor = (source) => rules.find((rule) => rule.source === source);
  const share = new Map(ruleFor("/share/:path*").headers.map((h) => [h.key, h.value]));
  assert.equal(share.get("Referrer-Policy"), "no-referrer");
  assert.match(share.get("X-Robots-Tag"), /noindex/);
  const api = new Map(ruleFor("/api/:path*").headers.map((h) => [h.key, h.value]));
  assert.match(api.get("X-Robots-Tag"), /noindex/);
});

test("the microphone is only granted on voice routes", async () => {
  const rules = await nextConfig.headers();
  const voice = new Map(
    rules
      .find((rule) => rule.source === "/dashboard/voice/:path*")
      .headers.map((h) => [h.key, h.value]),
  );
  assert.match(voice.get("Permissions-Policy"), /microphone=\(self\)/);
  const voiceApi = new Map(
    rules.find((rule) => rule.source === "/api/voice/:path*").headers.map((h) => [h.key, h.value]),
  );
  assert.match(voiceApi.get("Permissions-Policy"), /microphone=\(self\)/);
});
