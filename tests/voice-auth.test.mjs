import test from "node:test";
import assert from "node:assert/strict";
import {
  createVoiceCapability,
  getVoiceWorkerUrl,
  verifyVoiceCapability,
  verifyVoiceServiceRequest,
  voiceServiceSignature,
} from "../src/lib/voice-auth.ts";

const capabilitySecret = "capability-test-secret-that-is-at-least-32-bytes";
const previousCapabilitySecret = "capability-previous-test-value-over-32-bytes-ok";
const serviceSecret = "service-test-secret-that-is-at-least-32-bytes";
const previousServiceSecret = "service-previous-test-value-over-32-bytes-ok";
const wrongSecret = "wrong-untrusted-test-value-over-32-bytes-ok";

test.beforeEach(() => {
  process.env.VOICE_CAPABILITY_SECRET = capabilitySecret;
  process.env.VOICE_SERVICE_SECRET = serviceSecret;
  delete process.env.VOICE_CAPABILITY_SECRET_PREVIOUS;
  delete process.env.VOICE_SERVICE_SECRET_PREVIOUS;
});

test("creates a short-lived capability bound to the user and session", () => {
  const now = new Date("2026-09-02T10:00:00.000Z");
  const { token, claims } = createVoiceCapability("user_123", "session_123", "hi-IN", now);
  assert.equal(claims.locale, "hi-IN");
  assert.equal(claims.exp - claims.iat, 120);
  assert.deepEqual(verifyVoiceCapability(token, now), claims);
  assert.equal(verifyVoiceCapability(`${token.slice(0, -1)}x`, now), null);
  assert.equal(verifyVoiceCapability(token, new Date("2026-09-02T10:02:01.000Z")), null);
});

test("supports optional maxSec claim while remaining backwards compatible when omitted", () => {
  const now = new Date("2026-09-02T10:00:00.000Z");
  const { token, claims } = createVoiceCapability("user_123", "session_123", "en-IN", {
    now,
    maxSec: 300,
  });
  assert.equal(claims.maxSec, 300);
  assert.deepEqual(verifyVoiceCapability(token, now), claims);
});

test("accepts current and previous capability secrets during rotation, signs only with current", () => {
  const now = new Date("2026-09-02T10:00:00.000Z");
  process.env.VOICE_CAPABILITY_SECRET = previousCapabilitySecret;
  const oldToken = createVoiceCapability("user_123", "session_123", "en-IN", now).token;

  // Rotate: new secret is current, old secret is previous.
  process.env.VOICE_CAPABILITY_SECRET = capabilitySecret;
  process.env.VOICE_CAPABILITY_SECRET_PREVIOUS = previousCapabilitySecret;

  // Newly minted token signs ONLY with current, so verifying without PREVIOUS succeeds,
  // and verifying when current is swapped back to previous fails.
  const newToken = createVoiceCapability("user_123", "session_456", "en-IN", now).token;
  assert.ok(verifyVoiceCapability(oldToken, now));
  assert.ok(verifyVoiceCapability(newToken, now));

  // Without PREVIOUS set, oldToken is rejected; newToken still passes.
  delete process.env.VOICE_CAPABILITY_SECRET_PREVIOUS;
  assert.equal(verifyVoiceCapability(oldToken, now), null);
  assert.ok(verifyVoiceCapability(newToken, now));

  // Unknown secret is always rejected even with PREVIOUS set.
  process.env.VOICE_CAPABILITY_SECRET_PREVIOUS = previousCapabilitySecret;
  process.env.VOICE_CAPABILITY_SECRET = wrongSecret;
  const untrustedToken = createVoiceCapability("user_123", "session_789", "en-IN", now).token;
  process.env.VOICE_CAPABILITY_SECRET = capabilitySecret;
  assert.equal(verifyVoiceCapability(untrustedToken, now), null);
});

test("authenticates the exact request body and rejects stale or changed requests", () => {
  const now = new Date("2026-09-02T10:00:00.000Z");
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const nonce = "unique_nonce_value_12345";
  const body = JSON.stringify({ sessionId: "session_123" });
  const signature = voiceServiceSignature("POST", "/api/voice/context", timestamp, nonce, body);
  const base = { method: "POST", pathname: "/api/voice/context", timestamp, nonce, signature };
  assert.equal(verifyVoiceServiceRequest({ ...base, body }, now), true);
  assert.equal(verifyVoiceServiceRequest({ ...base, body: `${body} ` }, now), false);
  assert.equal(
    verifyVoiceServiceRequest({ ...base, body }, new Date("2026-09-02T10:01:01.000Z")),
    false,
  );
});

test("accepts current and previous service secrets during rotation, signs only with current", () => {
  const now = new Date("2026-09-02T10:00:00.000Z");
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const nonce = "rotation_nonce_value_12345";
  const body = JSON.stringify({
    sessionId: "session_123",
    userId: "u1",
    durationSeconds: 10,
    ended: true,
  });

  const oldSig = voiceServiceSignature(
    "POST",
    "/api/voice/usage",
    timestamp,
    nonce,
    body,
    previousServiceSecret,
  );
  const currentSig = voiceServiceSignature("POST", "/api/voice/usage", timestamp, nonce, body);
  const badSig = voiceServiceSignature(
    "POST",
    "/api/voice/usage",
    timestamp,
    nonce,
    body,
    wrongSecret,
  );

  // Without PREVIOUS, only current passes.
  assert.equal(
    verifyVoiceServiceRequest(
      {
        method: "POST",
        pathname: "/api/voice/usage",
        timestamp,
        nonce,
        signature: currentSig,
        body,
      },
      now,
    ),
    true,
  );
  assert.equal(
    verifyVoiceServiceRequest(
      { method: "POST", pathname: "/api/voice/usage", timestamp, nonce, signature: oldSig, body },
      now,
    ),
    false,
  );

  // With PREVIOUS, both current and previous pass; wrong secret fails.
  process.env.VOICE_SERVICE_SECRET_PREVIOUS = previousServiceSecret;
  assert.equal(
    verifyVoiceServiceRequest(
      { method: "POST", pathname: "/api/voice/usage", timestamp, nonce, signature: oldSig, body },
      now,
    ),
    true,
  );
  assert.equal(
    verifyVoiceServiceRequest(
      {
        method: "POST",
        pathname: "/api/voice/usage",
        timestamp,
        nonce,
        signature: currentSig,
        body,
      },
      now,
    ),
    true,
  );
  assert.equal(
    verifyVoiceServiceRequest(
      { method: "POST", pathname: "/api/voice/usage", timestamp, nonce, signature: badSig, body },
      now,
    ),
    false,
  );
});

test("requires HTTPS for a deployed voice worker URL", () => {
  process.env.NODE_ENV = "production";
  process.env.CLOUDFLARE_VOICE_WORKER_URL = "http://voice.example.com/connect";
  assert.throws(() => getVoiceWorkerUrl(), /HTTPS/);
  process.env.CLOUDFLARE_VOICE_WORKER_URL = "https://voice.example.com/connect";
  assert.throws(() => getVoiceWorkerUrl(), /must be an origin/);
  process.env.CLOUDFLARE_VOICE_WORKER_URL = "https://voice.example.com";
  assert.equal(getVoiceWorkerUrl(), "https://voice.example.com/");
});
