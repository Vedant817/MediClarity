import test from "node:test";
import assert from "node:assert/strict";
import {
  IDLE_TIMEOUT_SECONDS,
  MAX_CONCURRENT_SESSIONS,
  MAX_SESSION_SECONDS,
  VOICE_MONTHLY_MINUTES_CAP,
  computeLeaseExpiresAt,
  computeVoiceSessionAllowance,
  currentUtcMonth,
  isVoiceLeaseExpired,
  monthlyVoiceCapSeconds,
  sanitizeDurationSeconds,
} from "../src/lib/voice-quota.ts";
import { verifyWithRotation } from "../src/lib/voice-auth.ts";

test("proposed per-plan voice caps and session constants match policy defaults", () => {
  assert.deepEqual(VOICE_MONTHLY_MINUTES_CAP, { free: 5, pro: 30, lab: 60 });
  assert.equal(MAX_SESSION_SECONDS, 600);
  assert.equal(IDLE_TIMEOUT_SECONDS, 90);
  assert.equal(MAX_CONCURRENT_SESSIONS, 1);
  assert.equal(monthlyVoiceCapSeconds("free"), 300);
  assert.equal(monthlyVoiceCapSeconds("pro"), 1800);
  assert.equal(monthlyVoiceCapSeconds("lab"), 3600);
});

test("computes remaining allowance and clamps maxSessionSeconds cleanly", () => {
  const freeFresh = computeVoiceSessionAllowance("free", 0);
  assert.equal(freeFresh.remainingSeconds, 300);
  assert.equal(freeFresh.remainingMinutes, 5);
  assert.equal(freeFresh.maxSessionSeconds, 300);
  assert.equal(freeFresh.idleTimeoutSeconds, 90);

  const proFresh = computeVoiceSessionAllowance("pro", 0);
  assert.equal(proFresh.remainingSeconds, 1800);
  assert.equal(proFresh.remainingMinutes, 30);
  // Clamped to MAX_SESSION_SECONDS (600) even when monthly quota is 1800s.
  assert.equal(proFresh.maxSessionSeconds, 600);

  const nearCap = computeVoiceSessionAllowance("free", 255);
  assert.equal(nearCap.remainingSeconds, 45);
  assert.equal(nearCap.remainingMinutes, 0.75);
  assert.equal(nearCap.maxSessionSeconds, 45);

  const overCap = computeVoiceSessionAllowance("free", 350);
  assert.equal(overCap.remainingSeconds, 0);
  assert.equal(overCap.remainingMinutes, 0);
  assert.equal(overCap.maxSessionSeconds, 0);
});

test("computes UTC month, duration sanitization, and lease expiry accurately", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  assert.equal(currentUtcMonth(now), "2026-12");

  assert.equal(sanitizeDurationSeconds(-5), 0);
  assert.equal(sanitizeDurationSeconds(Number.NaN), 0);
  assert.equal(sanitizeDurationSeconds(42.6), 43);
  assert.equal(sanitizeDurationSeconds(1500), MAX_SESSION_SECONDS);

  const lease = computeLeaseExpiresAt(300, now);
  // 300s session + 60s grace = 360s
  assert.equal(lease.getTime() - now.getTime(), 360_000);
  assert.equal(isVoiceLeaseExpired(lease, now), false);
  assert.equal(isVoiceLeaseExpired(lease, new Date(lease.getTime())), true);
  assert.equal(isVoiceLeaseExpired(null, now), true);
});

test("verifyWithRotation tries current first, falls back to previous, and rejects when neither matches", () => {
  const seen = [];
  const acceptCurrent = verifyWithRotation(
    (secret) => {
      seen.push(secret);
      return secret === "cur" ? { ok: true, key: secret } : null;
    },
    "cur",
    "prev",
  );
  assert.deepEqual(acceptCurrent, { ok: true, key: "cur" });
  assert.deepEqual(seen, ["cur"]);

  seen.length = 0;
  const acceptPrev = verifyWithRotation(
    (secret) => {
      seen.push(secret);
      return secret === "prev" ? { ok: true, key: secret } : null;
    },
    "cur",
    "prev",
  );
  assert.deepEqual(acceptPrev, { ok: true, key: "prev" });
  assert.deepEqual(seen, ["cur", "prev"]);

  seen.length = 0;
  const rejectMissingPrev = verifyWithRotation((secret) => {
    seen.push(secret);
    return secret === "other" ? true : false;
  }, "cur");
  assert.equal(rejectMissingPrev, null);
  assert.deepEqual(seen, ["cur"]);
});
