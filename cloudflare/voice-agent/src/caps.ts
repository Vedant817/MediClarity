import { signServiceRequest, type PatientContextEnv } from "./patient-context";

export const MAX_SESSION_SECONDS = 600;
export const IDLE_TIMEOUT_SECONDS = 90;

export type CapStopReason = "max_duration" | "idle_timeout" | "quota_exhausted" | "client_ended";

export interface VoiceCapConfig {
  tokenMaxSeconds?: number;
  remainingSeconds?: number;
  maxSessionSeconds?: number;
  idleTimeoutSeconds?: number;
  startedAtMs?: number;
  reportedSeconds?: number;
}

export interface VoiceCapStatus {
  allowed: boolean;
  reason: CapStopReason | null;
  elapsedSeconds: number;
  remainingSeconds: number;
  idleSeconds: number;
}

export interface VoiceUsageReportPayload {
  sessionId: string;
  userId: string;
  durationSeconds: number;
  ended: boolean;
}

export function resolveCapSeconds(config: VoiceCapConfig): {
  maxSeconds: number;
  idleTimeoutSeconds: number;
} {
  let maxSeconds = MAX_SESSION_SECONDS;
  for (const candidate of [
    config.maxSessionSeconds,
    config.tokenMaxSeconds,
    config.remainingSeconds,
  ]) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      maxSeconds = Math.min(maxSeconds, Math.max(0, Math.floor(candidate)));
    }
  }
  const idleTimeoutSeconds =
    typeof config.idleTimeoutSeconds === "number" &&
    Number.isFinite(config.idleTimeoutSeconds) &&
    config.idleTimeoutSeconds > 0
      ? Math.min(MAX_SESSION_SECONDS, Math.floor(config.idleTimeoutSeconds))
      : IDLE_TIMEOUT_SECONDS;
  return { maxSeconds, idleTimeoutSeconds };
}

export class VoiceSessionCapController {
  readonly maxSeconds: number;
  readonly idleTimeoutSeconds: number;
  readonly startedAtMs: number;
  private lastActivityAtMs: number;
  private endedAtMs: number | null = null;
  private stopReason: CapStopReason | null = null;
  private reportedSeconds: number;

  constructor(config: VoiceCapConfig = {}) {
    const resolved = resolveCapSeconds(config);
    this.maxSeconds = resolved.maxSeconds;
    this.idleTimeoutSeconds = resolved.idleTimeoutSeconds;
    this.startedAtMs = config.startedAtMs ?? Date.now();
    this.lastActivityAtMs = this.startedAtMs;
    this.reportedSeconds =
      typeof config.reportedSeconds === "number" && Number.isFinite(config.reportedSeconds)
        ? Math.max(0, Math.min(this.maxSeconds, Math.floor(config.reportedSeconds)))
        : 0;
    if (this.maxSeconds <= 0) {
      this.stopReason = "quota_exhausted";
      this.endedAtMs = this.startedAtMs;
    }
  }

  recordActivity(nowMs = Date.now()): boolean {
    const status = this.check(nowMs);
    if (!status.allowed) return false;
    this.lastActivityAtMs = Math.max(this.lastActivityAtMs, nowMs);
    return true;
  }

  elapsedSeconds(nowMs = Date.now()): number {
    const effectiveNow = this.endedAtMs ?? nowMs;
    const elapsedMs = Math.max(0, effectiveNow - this.startedAtMs);
    if (elapsedMs === 0) return 0;
    return Math.min(this.maxSeconds, Math.ceil(elapsedMs / 1000));
  }

  remainingSessionSeconds(nowMs = Date.now()): number {
    return Math.max(0, this.maxSeconds - this.elapsedSeconds(nowMs));
  }

  idleSeconds(nowMs = Date.now()): number {
    const effectiveNow = this.endedAtMs ?? nowMs;
    return Math.max(0, Math.floor((effectiveNow - this.lastActivityAtMs) / 1000));
  }

  check(nowMs = Date.now()): VoiceCapStatus {
    if (this.stopReason !== null) {
      return {
        allowed: false,
        reason: this.stopReason,
        elapsedSeconds: this.elapsedSeconds(nowMs),
        remainingSeconds: 0,
        idleSeconds: this.idleSeconds(nowMs),
      };
    }
    const elapsedMs = Math.max(0, nowMs - this.startedAtMs);
    const idleMs = Math.max(0, nowMs - this.lastActivityAtMs);

    if (this.maxSeconds <= 0) {
      this.markEnded("quota_exhausted", nowMs);
    } else if (elapsedMs >= this.maxSeconds * 1000) {
      this.markEnded("max_duration", nowMs);
    } else if (idleMs >= this.idleTimeoutSeconds * 1000) {
      this.markEnded("idle_timeout", nowMs);
    }

    if (this.stopReason !== null) {
      return {
        allowed: false,
        reason: this.stopReason,
        elapsedSeconds: this.elapsedSeconds(nowMs),
        remainingSeconds: 0,
        idleSeconds: this.idleSeconds(nowMs),
      };
    }

    return {
      allowed: true,
      reason: null,
      elapsedSeconds: this.elapsedSeconds(nowMs),
      remainingSeconds: this.remainingSessionSeconds(nowMs),
      idleSeconds: this.idleSeconds(nowMs),
    };
  }

  markEnded(reason: CapStopReason = "client_ended", nowMs = Date.now()): CapStopReason {
    if (this.stopReason === null) {
      this.stopReason = reason;
      this.endedAtMs = Math.max(this.startedAtMs, nowMs);
    }
    return this.stopReason;
  }

  getStopReason(): CapStopReason | null {
    return this.stopReason;
  }

  getReportedSeconds(): number {
    return this.reportedSeconds;
  }

  buildUsagePayload(
    identity: { sessionId: string; userId: string },
    options: { ended?: boolean; nowMs?: number } = {},
  ): VoiceUsageReportPayload {
    const nowMs = options.nowMs ?? Date.now();
    const total = this.elapsedSeconds(nowMs);
    const durationSeconds = Math.max(0, total - this.reportedSeconds);
    return {
      sessionId: identity.sessionId,
      userId: identity.userId,
      durationSeconds,
      ended: options.ended ?? true,
    };
  }

  markUsageReported(durationSeconds: number): void {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return;
    this.reportedSeconds = Math.min(
      this.maxSeconds,
      this.reportedSeconds + Math.round(durationSeconds),
    );
  }
}

export async function postVoiceUsageReport(
  env: PatientContextEnv,
  payload: VoiceUsageReportPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const endpoint = new URL("/api/voice/usage", env.NEXT_ORIGIN);
  const body = JSON.stringify(payload);

  for (let attempt = 0; attempt <= 2; attempt += 1) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = crypto.randomUUID();
    const signed = await signServiceRequest(env.VOICE_SERVICE_SECRET, {
      timestamp,
      nonce,
      method: "POST",
      pathname: endpoint.pathname,
      body,
    });
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": crypto.randomUUID(),
          "x-voice-timestamp": timestamp,
          "x-voice-nonce": nonce,
          "x-voice-signature": signed.signature,
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) return true;
      const retryable =
        response.status === 408 || response.status === 429 || response.status >= 500;
      if (!retryable || attempt === 2) return false;
    } catch {
      if (attempt === 2) return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
  }
  return false;
}
