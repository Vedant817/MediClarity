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
import {
  fetchPatientContextWithLimits,
  lastSeededAssistantText,
  NonRetryableContextError,
  type PatientContext,
} from "./patient-context";
import { buildClinicalSystemPrompt } from "./prompt";
import { cleanVoiceTranscript } from "./transcript-filter";
import {
  confirmationFor,
  detectTurnControlIntent,
  emergencyFor,
  emptyAnswerFor,
  greetingFor,
  isVoiceLocale,
  notInRecordFor,
  repeatFor,
  sessionExpiredFor,
  type VoiceLocale,
} from "./languages";
import { generateVoiceAnswer, repairSpokenTranscript } from "./workers-ai-llm";
import { isEmergencyUtterance, sanitizeVoiceAnswer } from "./voice-safety";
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
  VOICE_SERVICE_SECRET_PREVIOUS?: string;
}

class PatientAgentBase extends Agent<AppEnv> {}

const VoiceAgent = withVoice(PatientAgentBase, { historyLimit: 24, maxMessageCount: 500 });

const CAP_CHECK_INTERVAL_MS = 5_000;
const USAGE_HEARTBEAT_INTERVAL_MS = 60_000;

const RECORD_SPECIFIC_QUERY_RE =
  /\b(my (?:latest |recent |last )?(?:labs?|reports?|results?|medications?|medicines?|meds|appointments?|hemoglobin|hba1c|tsh|glucose|cholesterol|creatinine)|what (?:was|were|is|are) my\b|when is my\b|list my\b|show my\b)/iu;

export function isRecordEmpty(context: PatientContext): boolean {
  return (
    context.recordCounts.reportCount === 0 &&
    context.recordCounts.labCount === 0 &&
    context.recordCounts.medicationCount === 0 &&
    context.recordCounts.appointmentCount === 0 &&
    context.recentReports.length === 0 &&
    context.recentLabs.length === 0 &&
    context.activeMedications.length === 0 &&
    context.upcomingAppointments.length === 0
  );
}

export class PatientVoiceAgent extends VoiceAgent {
  private patientContext: PatientContext | null = null;
  private capController: VoiceSessionCapController | null = null;
  private capTimer: ReturnType<typeof setInterval> | null = null;
  private lastHeartbeatAtMs = 0;
  private usageEndedSent = false;
  private interrupted = false;
  private pendingHeardConfirmation: string | null = null;
  private activeConnectionId: string | null = null;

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
    this.sql`CREATE TABLE IF NOT EXISTS patient_session_state (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      pending_confirmation TEXT,
      last_assistant_text TEXT,
      session_ended INTEGER NOT NULL DEFAULT 0
    )`;
  }

  private getSessionState(): {
    pendingConfirmation: string | null;
    lastAssistantText: string | null;
    sessionEnded: boolean;
  } {
    const row = this.sql<{
      pending_confirmation: string | null;
      last_assistant_text: string | null;
      session_ended: number;
    }>`SELECT pending_confirmation, last_assistant_text, session_ended FROM patient_session_state WHERE singleton = 1`[0];
    if (!row) {
      return { pendingConfirmation: null, lastAssistantText: null, sessionEnded: false };
    }
    return {
      pendingConfirmation: row.pending_confirmation ?? null,
      lastAssistantText: row.last_assistant_text ?? null,
      sessionEnded: row.session_ended === 1,
    };
  }

  private setPendingConfirmation(heard: string | null): void {
    this
      .sql`INSERT INTO patient_session_state (singleton, pending_confirmation, last_assistant_text, session_ended)
      VALUES (1, ${heard}, NULL, 0)
      ON CONFLICT(singleton) DO UPDATE SET pending_confirmation = excluded.pending_confirmation`;
  }

  private setLastAssistantText(text: string): void {
    const clipped = text.slice(0, 6_000);
    this
      .sql`INSERT INTO patient_session_state (singleton, pending_confirmation, last_assistant_text, session_ended)
      VALUES (1, NULL, ${clipped}, 0)
      ON CONFLICT(singleton) DO UPDATE SET last_assistant_text = excluded.last_assistant_text`;
  }

  private markSessionEndedInDb(): void {
    this
      .sql`INSERT INTO patient_session_state (singleton, pending_confirmation, last_assistant_text, session_ended)
      VALUES (1, NULL, NULL, 1)
      ON CONFLICT(singleton) DO UPDATE SET
        pending_confirmation = NULL,
        last_assistant_text = NULL,
        session_ended = 1`;
  }

  private wipePatientContextSnapshot(): void {
    this.patientContext = null;
    this.sql`DELETE FROM patient_session_context WHERE singleton = 1`;
  }

  prepareSession(
    identity: AgentProps,
    patientContext: PatientContext,
    caps?: SessionCapsInput,
  ): void {
    if (!identity.userId || identity.sessionId !== this.name) {
      throw new Error("invalid session identity");
    }
    const state = this.getSessionState();
    if (state.sessionEnded) {
      throw new Error("session has already ended");
    }
    const existing = this.sql<{
      user_id: string;
    }>`SELECT user_id FROM patient_session_context WHERE singleton = 1`[0];
    if (existing && existing.user_id !== identity.userId) {
      throw new Error("session identity cannot change");
    }
    const serialized = JSON.stringify(patientContext);
    const now = Date.now();
    this
      .sql`INSERT INTO patient_session_context (singleton, user_id, session_id, context_json, updated_at)
      VALUES (1, ${identity.userId}, ${identity.sessionId}, ${serialized}, ${now})
      ON CONFLICT(singleton) DO UPDATE SET
        context_json = excluded.context_json,
        updated_at = excluded.updated_at`;
    this.patientContext = patientContext;

    // Prime the deterministic repeat fast path from the resume seed: a
    // re-minted session has no lastAssistantText yet, so "repeat that"
    // would fall back to the generic repeat prompt even though the last
    // answer is right there in the seeded conversation. Only when this
    // session has produced no assistant text of its own.
    if (!state.lastAssistantText) {
      const seededAnswer = lastSeededAssistantText(patientContext.conversationSeed);
      if (seededAnswer) this.setLastAssistantText(seededAnswer);
    }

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
    this.lastHeartbeatAtMs = now;
    this.usageEndedSent = false;
  }

  private loadIdentity(): AgentProps | null {
    const contextRow = this.sql<{ user_id: string; session_id: string }>`
      SELECT user_id, session_id FROM patient_session_context WHERE singleton = 1
    `[0];
    if (contextRow && contextRow.session_id === this.name) {
      return { userId: contextRow.user_id, sessionId: contextRow.session_id };
    }
    // Fallback to caps table so final usage reports still fire after context wipe.
    const capsRow = this.sql<{ user_id: string; session_id: string }>`
      SELECT user_id, session_id FROM patient_session_caps WHERE singleton = 1
    `[0];
    if (!capsRow || capsRow.session_id !== this.name) return null;
    return { userId: capsRow.user_id, sessionId: capsRow.session_id };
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

  private async flushUsageReport(ended: boolean): Promise<boolean> {
    if (ended && this.usageEndedSent) return true;
    const identity = this.loadIdentity();
    if (!identity) return false;
    const caps = this.loadCapController();
    const payload = caps.buildUsagePayload(identity, { ended });
    if (!ended && payload.durationSeconds <= 0) return true;
    try {
      const ok = await postVoiceUsageReport(this.env, payload);
      if (ok) {
        caps.markUsageReported(payload.durationSeconds);
        this
          .sql`UPDATE patient_session_caps SET reported_seconds = ${caps.getReportedSeconds()} WHERE singleton = 1`;
        if (ended) this.usageEndedSent = true;
      } else {
        console.warn("voice.usage_report_unacknowledged", { ended });
      }
      return ok;
    } catch {
      console.error("voice.usage_report_failed", { ended });
      return false;
    }
  }

  private async terminateForCap(connection: Connection, reason: CapStopReason): Promise<void> {
    // Ignore stale cap timers if a replacement connection already owns this session.
    if (this.activeConnectionId && this.activeConnectionId !== connection.id) {
      return;
    }
    this.activeConnectionId = null;
    this.clearCapTimer();
    const caps = this.loadCapController();
    caps.markEnded(reason);
    try {
      connection.send(JSON.stringify({ type: "voice_cap_reached", reason }));
    } catch {
      // Connection may already be closing.
    }
    await this.flushUsageReport(true);
    this.wipePatientContextSnapshot();
    this.markSessionEndedInDb();
    try {
      connection.close(1000, reason);
    } catch {
      // Ignore already-closed WebSocket.
    }
  }

  private loadPatientContext(): PatientContext | null {
    if (this.patientContext) return this.patientContext;
    if (this.getSessionState().sessionEnded) return null;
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
    if (this.getSessionState().sessionEnded) return false;
    if (this.loadPatientContext() === null) return false;
    const status = this.loadCapController().check(Date.now());
    return status.allowed;
  }

  async onCallStart(connection: Connection): Promise<void> {
    const now = Date.now();
    this.activeConnectionId = connection.id;
    const caps = this.loadCapController();
    caps.recordActivity(now);
    this.lastHeartbeatAtMs = now;
    this.clearCapTimer();
    this.capTimer = setInterval(() => {
      const tick = Date.now();
      const status = caps.check(tick);
      if (!status.allowed && status.reason) {
        void this.terminateForCap(connection, status.reason);
        return;
      }
      if (tick - this.lastHeartbeatAtMs >= USAGE_HEARTBEAT_INTERVAL_MS) {
        this.lastHeartbeatAtMs = tick;
        void this.flushUsageReport(false);
      }
    }, CAP_CHECK_INTERVAL_MS);

    const greeting = greetingFor(this.voiceLocale(), this.loadPatientContext()?.displayName);
    // Never overwrite a real last answer with the greeting: on a resumed
    // session prepareSession primed lastAssistantText from the seeded
    // conversation (and on SDK reconnect it holds the pre-drop answer),
    // and "repeat that" as the first turn must recover that answer.
    if (!this.getSessionState().lastAssistantText) {
      this.setLastAssistantText(greeting);
    }
    await this.speak(connection, greeting);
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
    const locale = this.voiceLocale();
    // 1. Sub-millisecond emergency intercept BEFORE any cap/LLM work.
    if (isEmergencyUtterance(transcript)) {
      const urgent = emergencyFor(locale);
      this.setPendingConfirmation(null);
      this.setLastAssistantText(urgent);
      return urgent;
    }

    const state = this.getSessionState();
    if (state.sessionEnded) {
      return sessionExpiredFor(locale);
    }

    const caps = this.loadCapController();
    const status = caps.check(Date.now());
    if (!status.allowed) {
      await this.flushUsageReport(true);
      this.wipePatientContextSnapshot();
      this.markSessionEndedInDb();
      return sessionExpiredFor(locale);
    }
    caps.recordActivity(Date.now());

    const patientContext = this.loadPatientContext();
    if (!patientContext) {
      return `I can't securely load your record right now. Please try again later. ${emergencyFor(locale)}`;
    }

    try {
      const wasInterrupted = this.interrupted;
      this.interrupted = false;

      // 2. Low-confidence confirmation prompt (persisted across DO hibernation).
      const heard = this.pendingHeardConfirmation;
      this.pendingHeardConfirmation = null;
      if (heard) {
        if (isEmergencyUtterance(heard)) {
          const urgent = emergencyFor(locale);
          this.setPendingConfirmation(null);
          this.setLastAssistantText(urgent);
          return urgent;
        }
        this.setPendingConfirmation(heard);
        const prompt = confirmationFor(locale, heard);
        this.setLastAssistantText(prompt);
        return prompt;
      }

      // 3. Deterministic turn control: repeat, confirm_yes, confirm_no(+correction).
      const control = detectTurnControlIntent(transcript, Boolean(state.pendingConfirmation));
      let effectiveTranscript = transcript;
      if (control.kind === "repeat") {
        return state.lastAssistantText ?? repeatFor(locale);
      }
      if (control.kind === "confirm_yes" && state.pendingConfirmation) {
        effectiveTranscript = state.pendingConfirmation;
        this.setPendingConfirmation(null);
      } else if (control.kind === "confirm_no") {
        this.setPendingConfirmation(null);
        if (!control.correction) {
          return repeatFor(locale);
        }
        effectiveTranscript = control.correction;
      } else if (state.pendingConfirmation) {
        // Patient asked a brand new question instead of saying yes/no.
        this.setPendingConfirmation(null);
      }

      // Re-check emergency on confirmed/corrected transcript (0 LLM calls).
      if (isEmergencyUtterance(effectiveTranscript)) {
        const urgent = emergencyFor(locale);
        this.setLastAssistantText(urgent);
        return urgent;
      }

      const maxTurnMs = Math.min(30_000, Math.max(1_000, status.remainingSeconds * 1000));
      const turnSignal = AbortSignal.any([context.signal, AbortSignal.timeout(maxTurnMs)]);
      const repaired = await repairSpokenTranscript(
        this.env.AI,
        effectiveTranscript,
        buildMedicalKeyterms(patientContext),
        turnSignal,
      );

      // Re-check emergency after repair BEFORE invoking the answer LLM.
      const repairedForSafety =
        repaired === effectiveTranscript
          ? effectiveTranscript
          : `${effectiveTranscript}\n${repaired}`;
      if (isEmergencyUtterance(repairedForSafety)) {
        const urgent = emergencyFor(locale);
        this.setLastAssistantText(urgent);
        return urgent;
      }

      // Fast-path empty-record response: prevents hallucinated labs/meds.
      if (isRecordEmpty(patientContext) && RECORD_SPECIFIC_QUERY_RE.test(repaired)) {
        const emptyRecordReply = notInRecordFor(locale);
        this.setLastAssistantText(emptyRecordReply);
        return emptyRecordReply;
      }

      const candidate = await generateVoiceAnswer(
        this.env.AI,
        buildClinicalSystemPrompt(patientContext, locale, wasInterrupted),
        context.messages.map((message) => ({
          role: message.role as "user" | "assistant",
          content: message.content,
        })),
        repaired === effectiveTranscript
          ? effectiveTranscript
          : `Speech-to-text heard: ${effectiveTranscript}\nInterpreted request: ${repaired}`,
        turnSignal,
      );
      if (context.signal.aborted) return "";
      if (!candidate) return emptyAnswerFor(locale);
      caps.recordActivity(Date.now());
      const safety = sanitizeVoiceAnswer(repairedForSafety, candidate, locale);
      this.setLastAssistantText(safety.text);
      return safety.text;
    } catch {
      if (context.signal.aborted) return "";
      console.error("voice.turn_failed");
      return "The voice service is temporarily busy right now. Please try again in a moment, or check Record Chat.";
    }
  }

  onInterrupt(_connection: Connection): void {
    // withVoice aborts context.signal and queued TTS before invoking this hook.
    this.interrupted = true;
    this.loadCapController().recordActivity(Date.now());
    console.info("voice.turn_interrupted");
  }

  async onClose(connection: Connection): Promise<void> {
    // Ignore stale close events when a replacement connection already owns this session.
    if (this.activeConnectionId && this.activeConnectionId !== connection.id) {
      return;
    }
    this.activeConnectionId = null;
    this.clearCapTimer();
    this.interrupted = false;
    this.pendingHeardConfirmation = null;
    // Wipe the PHI snapshot synchronously on disconnect (even abrupt drops without end_call).
    // Do not call markSessionEndedInDb() here so brief network drops can reconnect via
    // fetch()->prepareSession() while the short-lived capability token is still valid.
    this.wipePatientContextSnapshot();
    if (!this.getSessionState().sessionEnded && !this.usageEndedSent) {
      await this.flushUsageReport(false);
    }
    console.info("voice.connection_closed");
  }

  async onCallEnd(connection: Connection): Promise<void> {
    if (this.activeConnectionId && this.activeConnectionId !== connection.id) {
      return;
    }
    this.activeConnectionId = null;
    this.clearCapTimer();
    this.interrupted = false;
    this.pendingHeardConfirmation = null;
    this.loadCapController().markEnded("client_ended");
    await this.flushUsageReport(true);
    // Delete the PHI snapshot immediately on call end (README & DPDP minimization).
    this.wipePatientContextSnapshot();
    this.markSessionEndedInDb();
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
    const allowedOrigins = env.ALLOWED_ORIGIN.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (!origin || !allowedOrigins.includes(origin)) {
      return json({ error: "forbidden_origin" }, 403);
    }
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

    try {
      const { patientContext, limits } = await fetchPatientContextWithLimits(env, {
        sessionId: claims.sid,
        capabilityToken: token,
      });
      const agent = await getAgentByName(env.PatientVoiceAgent, claims.sid);
      await agent.prepareSession({ userId: claims.sub, sessionId: claims.sid }, patientContext, {
        maxSeconds:
          limits?.maxSeconds !== undefined && claims.maxSec !== undefined
            ? Math.min(claims.maxSec, limits.maxSeconds)
            : (limits?.maxSeconds ?? claims.maxSec),
        idleTimeoutSeconds: limits?.idleTimeoutSeconds,
        remainingSeconds: limits?.remainingSeconds,
      });
    } catch (error) {
      if (error instanceof NonRetryableContextError && error.status === 429) {
        console.error("voice.connection_rejected", { reason: "quota_exceeded" });
        return json({ error: "voice_quota_exceeded" }, 429);
      }
      if (error instanceof NonRetryableContextError && error.status === 403) {
        console.error("voice.connection_rejected", { reason: "consent_or_forbidden" });
        return json({ error: "voice_forbidden" }, 403);
      }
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
