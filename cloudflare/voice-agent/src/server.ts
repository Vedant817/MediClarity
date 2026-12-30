import { Agent, getAgentByName, routeAgentRequest, type Connection } from "agents";
import { withVoice, type VoiceTurnContext } from "@cloudflare/voice";
import { agentInstanceName, connectionTokenFromRequest, verifyConnectionToken } from "./auth";
import {
  IDLE_TIMEOUT_SECONDS,
  MAX_SESSION_SECONDS,
  postVoiceUsageReport,
  resolveCapSeconds,
  VoiceSessionCapController,
  type CapStopReason,
} from "./caps";
import { fetchPatientContext, type PatientContext } from "./patient-context";
import { buildClinicalSystemPrompt } from "./prompt";
import { cleanVoiceTranscript } from "./transcript-filter";
import {
  confirmationFor,
  greetingFor,
  isVoiceLocale,
  repeatFor,
  type VoiceLocale,
} from "./languages";
import { generateVoiceAnswer, repairSpokenTranscript } from "./workers-ai-llm";
import { sanitizeVoiceAnswer } from "./voice-safety";
import {
  buildMedicalKeyterms,
  buildMedicalTranscriptionPrompt,
  parseVoiceConfirmation,
  parseVoiceRepeat,
  WorkersAIHybridTranscriber,
} from "./workers-ai-stt";

interface AgentProps extends Record<string, unknown> {
  userId: string;
  sessionId: string;
}

interface SessionCapsInput {
  maxSeconds?: number;
  idleTimeoutSeconds?: number;
  remainingSeconds?: number;
}

interface AppEnv extends Env {
  VOICE_CAPABILITY_SECRET: string;
  VOICE_CAPABILITY_SECRET_PREVIOUS?: string;
  VOICE_SERVICE_SECRET: string;
}

class PatientAgentBase extends Agent<AppEnv> {}

const VoiceAgent = withVoice(PatientAgentBase, { historyLimit: 24, maxMessageCount: 500 });

const CAP_CHECK_INTERVAL_MS = 5_000;

export class PatientVoiceAgent extends VoiceAgent {
  private patientContext: PatientContext | null = null;
  private capController: VoiceSessionCapController | null = null;
  private capTimer: ReturnType<typeof setInterval> | null = null;
  private usageEndedSent = false;
  private interrupted = false;
  private pendingHeardConfirmation: string | null = null;

  onStart(): void {
    this.sql`CREATE TABLE IF NOT EXISTS patient_session_context (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      context_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS patient_session_caps (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      max_seconds INTEGER NOT NULL,
      idle_timeout_seconds INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      reported_seconds INTEGER NOT NULL DEFAULT 0
    )`;
  }

  prepareSession(
    identity: AgentProps,
    patientContext: PatientContext,
    caps?: SessionCapsInput,
  ): void {
    if (!identity.userId || identity.sessionId !== this.name)
      throw new Error("invalid session identity");
    const existing = this.sql<{
      user_id: string;
    }>`SELECT user_id FROM patient_session_context WHERE singleton = 1`[0];
    if (existing && existing.user_id !== identity.userId)
      throw new Error("session identity cannot change");
    const serialized = JSON.stringify(patientContext);
    const now = Date.now();
    this
      .sql`INSERT INTO patient_session_context (singleton, user_id, session_id, context_json, updated_at)
      VALUES (1, ${identity.userId}, ${identity.sessionId}, ${serialized}, ${now})
      ON CONFLICT(singleton) DO UPDATE SET
        context_json = excluded.context_json,
        updated_at = excluded.updated_at`;
    this.patientContext = patientContext;

    const existingCaps = this.sql<{
      session_id: string;
      max_seconds: number;
      started_at: number;
      reported_seconds: number;
    }>`SELECT session_id, max_seconds, started_at, reported_seconds FROM patient_session_caps WHERE singleton = 1`[0];
    const resolved = resolveCapSeconds({
      tokenMaxSeconds: caps?.maxSeconds,
      remainingSeconds: caps?.remainingSeconds,
      idleTimeoutSeconds: caps?.idleTimeoutSeconds,
    });
    const isSameSession = existingCaps?.session_id === identity.sessionId;
    const startedAt = isSameSession ? existingCaps.started_at : now;
    const reportedSeconds = isSameSession ? existingCaps.reported_seconds : 0;
    const maxSeconds = isSameSession
      ? Math.min(existingCaps.max_seconds, resolved.maxSeconds)
      : resolved.maxSeconds;

    this
      .sql`INSERT INTO patient_session_caps (singleton, user_id, session_id, max_seconds, idle_timeout_seconds, started_at, reported_seconds)
      VALUES (1, ${identity.userId}, ${identity.sessionId}, ${maxSeconds}, ${resolved.idleTimeoutSeconds}, ${startedAt}, ${reportedSeconds})
      ON CONFLICT(singleton) DO UPDATE SET
        user_id = excluded.user_id,
        session_id = excluded.session_id,
        max_seconds = excluded.max_seconds,
        idle_timeout_seconds = excluded.idle_timeout_seconds,
        started_at = excluded.started_at,
        reported_seconds = excluded.reported_seconds`;

    this.capController = new VoiceSessionCapController({
      maxSessionSeconds: maxSeconds,
      idleTimeoutSeconds: resolved.idleTimeoutSeconds,
      startedAtMs: startedAt,
      reportedSeconds,
    });
    this.usageEndedSent = false;
  }

  private loadIdentity(): AgentProps | null {
    const row = this.sql<{ user_id: string; session_id: string }>`
      SELECT user_id, session_id FROM patient_session_context WHERE singleton = 1
    `[0];
    if (!row || row.session_id !== this.name) return null;
    return { userId: row.user_id, sessionId: row.session_id };
  }

  private loadCapController(): VoiceSessionCapController {
    if (this.capController) return this.capController;
    const row = this.sql<{
      session_id: string;
      max_seconds: number;
      idle_timeout_seconds: number;
      started_at: number;
      reported_seconds: number;
    }>`SELECT session_id, max_seconds, idle_timeout_seconds, started_at, reported_seconds FROM patient_session_caps WHERE singleton = 1`[0];
    if (!row || row.session_id !== this.name) {
      this.capController = new VoiceSessionCapController({
        maxSessionSeconds: MAX_SESSION_SECONDS,
        idleTimeoutSeconds: IDLE_TIMEOUT_SECONDS,
      });
      return this.capController;
    }
    this.capController = new VoiceSessionCapController({
      maxSessionSeconds: row.max_seconds,
      idleTimeoutSeconds: row.idle_timeout_seconds,
      startedAtMs: row.started_at,
      reportedSeconds: row.reported_seconds,
    });
    return this.capController;
  }

  private clearCapTimer(): void {
    if (this.capTimer !== null) {
      clearInterval(this.capTimer);
      this.capTimer = null;
    }
  }

  private async flushUsageReport(ended: boolean): Promise<void> {
    if (ended && this.usageEndedSent) return;
    const identity = this.loadIdentity();
    if (!identity) return;
    const caps = this.loadCapController();
    const payload = caps.buildUsagePayload(identity, { ended });
    if (ended) this.usageEndedSent = true;
    try {
      const ok = await postVoiceUsageReport(this.env, payload);
      if (ok) {
        caps.markUsageReported(payload.durationSeconds);
        this
          .sql`UPDATE patient_session_caps SET reported_seconds = ${caps.getReportedSeconds()} WHERE singleton = 1`;
      }
    } catch {
      console.error("voice.usage_report_failed");
    }
  }

  private async terminateForCap(connection: Connection, reason: CapStopReason): Promise<void> {
    this.clearCapTimer();
    const caps = this.loadCapController();
    caps.markEnded(reason);
    try {
      connection.send(JSON.stringify({ type: "voice_cap_reached", reason }));
    } catch {
      // Connection may already be closing.
    }
    await this.flushUsageReport(true);
    try {
      connection.close(1000, reason);
    } catch {
      // Ignore already-closed WebSocket.
    }
  }

  private loadPatientContext(): PatientContext | null {
    if (this.patientContext) return this.patientContext;
    const row = this.sql<{ session_id: string; context_json: string }>`
      SELECT session_id, context_json FROM patient_session_context WHERE singleton = 1
    `[0];
    if (!row || row.session_id !== this.name) return null;
    try {
      this.patientContext = JSON.parse(row.context_json) as PatientContext;
      return this.patientContext;
    } catch {
      return null;
    }
  }

  private voiceLocale(): VoiceLocale {
    const locale = this.loadPatientContext()?.preferences.locale;
    return isVoiceLocale(locale) ? locale : "en-IN";
  }

  createTranscriber(_connection: Connection) {
    const locale = this.voiceLocale();
    const context = this.loadPatientContext() ?? undefined;
    return new WorkersAIHybridTranscriber(
      this.env.AI,
      locale,
      buildMedicalTranscriptionPrompt(locale, context),
      buildMedicalKeyterms(context),
    );
  }

  async beforeCallStart(_connection: Connection): Promise<boolean> {
    if (this.loadPatientContext() === null) return false;
    const status = this.loadCapController().check(Date.now());
    return status.allowed;
  }

  async onCallStart(connection: Connection): Promise<void> {
    const caps = this.loadCapController();
    caps.recordActivity(Date.now());
    this.clearCapTimer();
    this.capTimer = setInterval(() => {
      const status = caps.check(Date.now());
      if (!status.allowed && status.reason) {
        void this.terminateForCap(connection, status.reason);
      }
    }, CAP_CHECK_INTERVAL_MS);

    const name = this.loadPatientContext()?.displayName;
    await this.speak(connection, greetingFor(this.voiceLocale(), name));
  }

  async afterTranscribe(transcript: string, connection: Connection): Promise<string | null> {
    const caps = this.loadCapController();
    const status = caps.check(Date.now());
    if (!status.allowed) {
      await this.terminateForCap(connection, status.reason ?? "max_duration");
      return null;
    }
    caps.recordActivity(Date.now());

    if (parseVoiceRepeat(transcript)) {
      this.pendingHeardConfirmation = null;
      await this.speak(connection, repeatFor(this.voiceLocale()));
      return null;
    }
    const confirmation = parseVoiceConfirmation(transcript);
    const cleaned = cleanVoiceTranscript(confirmation ?? transcript);
    this.pendingHeardConfirmation = confirmation && cleaned ? cleaned : null;
    return cleaned;
  }

  beforeSynthesize(text: string, connection: Connection): null {
    connection.send(
      JSON.stringify({
        type: "browser_tts",
        id: crypto.randomUUID(),
        locale: this.voiceLocale(),
        text: text.slice(0, 6_000),
      }),
    );
    return null;
  }

  async onTurn(transcript: string, context: VoiceTurnContext) {
    const caps = this.loadCapController();
    const status = caps.check(Date.now());
    if (!status.allowed) {
      await this.flushUsageReport(true);
      return "This voice session has reached its time limit. Please start a new session if you have more questions.";
    }
    caps.recordActivity(Date.now());

    const patientContext = this.loadPatientContext();
    if (!patientContext) {
      return "I can't securely load your record right now. Please try again later. If this is urgent, contact local emergency services.";
    }
    try {
      const wasInterrupted = this.interrupted;
      this.interrupted = false;
      const heard = this.pendingHeardConfirmation;
      this.pendingHeardConfirmation = null;
      if (heard) return confirmationFor(this.voiceLocale(), heard);
      const maxTurnMs = Math.min(30_000, Math.max(1_000, status.remainingSeconds * 1000));
      const turnSignal = AbortSignal.any([context.signal, AbortSignal.timeout(maxTurnMs)]);
      const repaired = await repairSpokenTranscript(
        this.env.AI,
        transcript,
        buildMedicalKeyterms(patientContext),
        turnSignal,
      );
      // If the patient's transcript names a red flag, the answer is known
      // deterministically — the model is not consulted. This mirrors triage.ts:
      // it keeps the most time-critical path free of network latency and keeps
      // the model from being able to downgrade an emergency.
      const repairedForSafety = repaired === transcript ? transcript : `${transcript}\n${repaired}`;
      const candidate = await generateVoiceAnswer(
        this.env.AI,
        buildClinicalSystemPrompt(patientContext, this.voiceLocale(), wasInterrupted),
        context.messages.map((message) => ({
          role: message.role as "user" | "assistant",
          content: message.content,
        })),
        repaired === transcript
          ? transcript
          : `Speech-to-text heard: ${transcript}\nInterpreted request: ${repaired}`,
        turnSignal,
      );
      if (context.signal.aborted) return "";
      if (!candidate) return "I didn't catch a complete answer. Please ask that again.";
      caps.recordActivity(Date.now());
      // Deterministic safety layer: emergency interception, anti-diagnosis,
      // reassurance removal, disclaimer enforcement.
      const safety = sanitizeVoiceAnswer(repairedForSafety, candidate, this.voiceLocale());
      return safety.text;
    } catch {
      if (context.signal.aborted) return "";
      console.error("voice.turn_failed");
      return "I had trouble answering just then. Please say that again.";
    }
  }

  onInterrupt(_connection: Connection): void {
    // withVoice aborts context.signal and queued TTS before invoking this hook.
    this.interrupted = true;
    this.loadCapController().recordActivity(Date.now());
    console.info("voice.turn_interrupted");
  }

  async onCallEnd(_connection: Connection): Promise<void> {
    this.clearCapTimer();
    this.interrupted = false;
    this.pendingHeardConfirmation = null;
    this.loadCapController().markEnded("client_ended");
    await this.flushUsageReport(true);
    console.info("voice.call_ended");
  }
}

function json(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("cache-control", "no-store");
  return Response.json(body, {
    status,
    headers,
  });
}

function unauthorized(): Response {
  return json({ error: "unauthorized" }, 401);
}

export default {
  async fetch(request: Request, env: AppEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "mediclarity-voice-agent" });
    }

    const instanceName = agentInstanceName(url.pathname);
    if (!instanceName) return json({ error: "not_found" }, 404);
    const origin = request.headers.get("origin");
    if (origin !== env.ALLOWED_ORIGIN) return json({ error: "forbidden_origin" }, 403);
    const token = connectionTokenFromRequest(request);
    if (!token) return unauthorized();

    let claims;
    try {
      claims = await verifyConnectionToken(token, env.VOICE_CAPABILITY_SECRET, {
        audience: env.TOKEN_AUDIENCE,
        previousSecret: env.VOICE_CAPABILITY_SECRET_PREVIOUS,
      });
    } catch {
      return unauthorized();
    }
    if (instanceName !== claims.sid) return unauthorized();

    let patientContext: PatientContext;
    try {
      patientContext = await fetchPatientContext(env, {
        sessionId: claims.sid,
        capabilityToken: token,
      });
      const agent = await getAgentByName(env.PatientVoiceAgent, claims.sid);
      await agent.prepareSession({ userId: claims.sub, sessionId: claims.sid }, patientContext, {
        maxSeconds: claims.maxSec,
      });
    } catch {
      console.error("voice.connection_rejected", { reason: "context_unavailable" });
      return json({ error: "voice_context_unavailable" }, 503);
    }

    // Do not forward the credential into the Durable Object's persisted connection URI.
    url.searchParams.delete("token");
    const sanitizedRequest = new Request(url, request);
    for (const name of ["authorization"]) sanitizedRequest.headers.delete(name);

    return (await routeAgentRequest(sanitizedRequest, env)) ?? json({ error: "not_found" }, 404);
  },
} satisfies ExportedHandler<AppEnv>;
