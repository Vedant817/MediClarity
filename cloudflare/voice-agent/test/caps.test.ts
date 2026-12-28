import { describe, expect, it, vi } from "vitest";
import {
  IDLE_TIMEOUT_SECONDS,
  MAX_SESSION_SECONDS,
  postVoiceUsageReport,
  resolveCapSeconds,
  VoiceSessionCapController,
} from "../src/caps";
import { verifyConnectionToken, type ConnectionClaims } from "../src/auth";

describe("voice cap controller", () => {
  it("clamps effective session cap by max, token claim, and remaining monthly quota", () => {
    expect(resolveCapSeconds({})).toEqual({
      maxSeconds: MAX_SESSION_SECONDS,
      idleTimeoutSeconds: IDLE_TIMEOUT_SECONDS,
    });
    expect(
      resolveCapSeconds({
        tokenMaxSeconds: 450,
        remainingSeconds: 180,
        idleTimeoutSeconds: 60,
      }),
    ).toEqual({
      maxSeconds: 180,
      idleTimeoutSeconds: 60,
    });
    expect(
      resolveCapSeconds({
        tokenMaxSeconds: 1200,
        remainingSeconds: 900,
      }),
    ).toEqual({
      maxSeconds: 600,
      idleTimeoutSeconds: IDLE_TIMEOUT_SECONDS,
    });
  });

  it("triggers a hard stop at max session duration (600s)", () => {
    const start = 1_700_000_000_000;
    const controller = new VoiceSessionCapController({ startedAtMs: start });

    // Keep activity fresh so idle timeout never fires first.
    for (let t = 60; t < 600; t += 60) {
      const now = start + t * 1000;
      expect(controller.recordActivity(now)).toBe(true);
      expect(controller.check(now)).toMatchObject({ allowed: true, reason: null });
    }

    const atCap = start + 600_000;
    const stopped = controller.check(atCap);
    expect(stopped).toMatchObject({
      allowed: false,
      reason: "max_duration",
      elapsedSeconds: 600,
      remainingSeconds: 0,
    });
    expect(controller.recordActivity(atCap + 5_000)).toBe(false);
  });

  it("triggers idle timeout after 90s without activity and resets on activity", () => {
    const start = 1_700_000_000_000;
    const controller = new VoiceSessionCapController({ startedAtMs: start });

    expect(controller.check(start + 89_000)).toMatchObject({
      allowed: true,
      idleSeconds: 89,
    });

    // Activity at 80s resets the 90s idle timer.
    expect(controller.recordActivity(start + 80_000)).toBe(true);
    expect(controller.check(start + 169_000)).toMatchObject({
      allowed: true,
      idleSeconds: 89,
    });

    // 90s after last activity (80s + 90s = 170s) triggers idle_timeout.
    const timedOut = controller.check(start + 170_000);
    expect(timedOut).toMatchObject({
      allowed: false,
      reason: "idle_timeout",
      elapsedSeconds: 170,
      remainingSeconds: 0,
    });
  });

  it("stops immediately when remaining quota is 0", () => {
    const start = 1_700_000_000_000;
    const controller = new VoiceSessionCapController({
      remainingSeconds: 0,
      startedAtMs: start,
    });
    expect(controller.check(start)).toMatchObject({
      allowed: false,
      reason: "quota_exhausted",
      elapsedSeconds: 0,
      remainingSeconds: 0,
    });
  });

  it("builds incremental and final usage report payloads and posts signed requests", async () => {
    const start = 1_700_000_000_000;
    const controller = new VoiceSessionCapController({
      tokenMaxSeconds: 300,
      startedAtMs: start,
    });

    const heartbeat = controller.buildUsagePayload(
      { sessionId: "session_1234567890", userId: "user_1" },
      { ended: false, nowMs: start + 45_000 },
    );
    expect(heartbeat).toEqual({
      sessionId: "session_1234567890",
      userId: "user_1",
      durationSeconds: 45,
      ended: false,
    });
    controller.markUsageReported(heartbeat.durationSeconds);

    controller.markEnded("client_ended", start + 72_500);
    const finalPayload = controller.buildUsagePayload(
      { sessionId: "session_1234567890", userId: "user_1" },
      { ended: true, nowMs: start + 80_000 },
    );
    // Elapsed is clamped at endedAtMs (72.5s -> ceil 73s), minus 45s already reported = 28s.
    expect(finalPayload).toEqual({
      sessionId: "session_1234567890",
      userId: "user_1",
      durationSeconds: 28,
      ended: true,
    });

    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const ok = await postVoiceUsageReport(
      {
        NEXT_ORIGIN: "https://app.mediclarity.example",
        VOICE_SERVICE_SECRET: "service-test-secret-with-at-least-32-bytes",
      },
      finalPayload,
      fetchMock as unknown as typeof fetch,
    );
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe("/api/voice/usage");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify(finalPayload));
    const headers = init.headers as Record<string, string>;
    expect(headers["x-voice-signature"]).toMatch(/^[a-f0-9]{64}$/);
  });

  it("retries transient 503 errors when reporting voice usage", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response("retry", { status: 503 });
      return Response.json({ ok: true });
    });
    const ok = await postVoiceUsageReport(
      {
        NEXT_ORIGIN: "https://app.mediclarity.example",
        VOICE_SERVICE_SECRET: "service-test-secret-with-at-least-32-bytes",
      },
      { sessionId: "session_1234567890", userId: "user_1", durationSeconds: 30, ended: false },
      fetchMock as unknown as typeof fetch,
    );
    expect(ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("verifies capability tokens with optional maxSec and previousSecret rotation", async () => {
    const encoder = new TextEncoder();
    const b64u = (v: Uint8Array | string) => {
      const bytes = typeof v === "string" ? encoder.encode(v) : v;
      return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    };
    const oldSecret = "old-worker-capability-secret-at-least-32-bytes";
    const newSecret = "new-worker-capability-secret-at-least-32-bytes";
    const claims: ConnectionClaims = {
      aud: "mediclarity-voice-worker",
      sub: "user_123",
      sid: "voice_session_123456",
      iat: 1_000,
      exp: 1_120,
      jti: "nonce_1234567890",
      locale: "en-IN",
      maxSec: 240,
    };
    const input = `${b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64u(JSON.stringify(claims))}`;
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(oldSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(input)));
    const token = `${input}.${b64u(sig)}`;

    await expect(
      verifyConnectionToken(token, newSecret, {
        audience: claims.aud,
        now: 1_050,
        previousSecret: oldSecret,
      }),
    ).resolves.toEqual(claims);

    await expect(
      verifyConnectionToken(token, newSecret, {
        audience: claims.aud,
        now: 1_050,
      }),
    ).rejects.toThrow("invalid signature");
  });
});
