export interface VoiceConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface PatientContext {
  displayName?: string;
  conversationSeed?: VoiceConversationTurn[];
  generatedAt?: string;
  preferences: { locale?: string; regionProfile?: string; dateFormat?: string };
  recentReports: Array<{ reportDate?: string; sourceLab?: string; summary: string }>;
  recentLabs: Array<{
    test: string;
    value: number;
    unit?: string;
    flag?: string;
    date?: string;
    referenceRange?: { min?: number; max?: number };
  }>;
  activeMedications: Array<{ name: string; dose?: string; frequency?: string; startDate?: string }>;
  medicationHistory: Array<{
    name: string;
    dose?: string;
    frequency?: string;
    startDate?: string;
    endDate?: string;
    status?: string;
  }>;
  upcomingAppointments: Array<{
    date: string;
    time?: string;
    providerName?: string;
    specialty?: string;
    appointmentType?: string;
  }>;
  appointmentHistory: Array<{
    date: string;
    time?: string;
    providerName?: string;
    specialty?: string;
    appointmentType?: string;
    status?: string;
  }>;
  recordCounts: {
    reportCount: number;
    labCount: number;
    medicationCount: number;
    appointmentCount: number;
  };
}

export interface PatientContextEnv {
  NEXT_ORIGIN: string;
  VOICE_SERVICE_SECRET: string;
}

const encoder = new TextEncoder();
const MAX_CONTEXT_BYTES = 64 * 1024;

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

export async function signServiceRequest(
  secret: string,
  input: { timestamp: string; nonce: string; method: string; pathname: string; body: string },
): Promise<{ bodyHash: string; signature: string }> {
  if (encoder.encode(secret).byteLength < 32) throw new Error("service secret is too short");
  const bodyHash = await sha256(input.body);
  const canonical = `${input.method.toUpperCase()}\n${input.pathname}\n${input.timestamp}\n${input.nonce}\n${bodyHash}`;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return {
    bodyHash,
    signature: hex(await crypto.subtle.sign("HMAC", key, encoder.encode(canonical))),
  };
}

function text(value: unknown, max = 500): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    // Strip control chars, zero-width marks, bidi overrides, and delimiter tokens.
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ")
    .replace(/<\/?(?:patient_context|recent_conversation)>/gi, " ")
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return cleaned || undefined;
}

function list(value: unknown, limit: number): unknown[] {
  return Array.isArray(value) ? value.slice(0, limit) : [];
}

function reportFindings(value: unknown): string | undefined {
  const summary = text(value, 4000);
  if (!summary) return undefined;
  const questionSection =
    /(?:^|\n|\.\s+)(?:\d+[.)]\s*)?(?:questions?\s+(?:to\s+ask|for)\s+(?:your\s+)?(?:doctor|physician|clinician)|appropriate\s+questions?\s+for\s+(?:a\s+)?clinician)\b/iu;
  const match = questionSection.exec(summary);
  if (!match) return summary;
  const keepDot = match[0].startsWith(".") ? "." : "";
  const findings = `${summary.slice(0, match.index)}${keepDot}`
    .replace(/(?:\d+[.)]|[-–—:])?\s*$/u, "")
    .trim();
  return findings || undefined;
}

const MAX_SEED_TURNS = 12;
const MAX_SEED_TURN_CHARS = 500;
// The per-turn and count caps above are the primary bound: 12 turns × 500
// chars can never exceed 6,000, so this total is a defense-in-depth
// backstop — it only bites if those caps are ever raised independently —
// not the mechanism that enforces the total today.
const MAX_SEED_TOTAL_CHARS = 6_000;

/**
 * Re-sanitize the per-mint conversation resume seed arriving inside the
 * context snapshot. Defense in depth: the mint route already sanitized,
 * but the worker never trusts the wire — newest turns win the char budget
 * and anything unusable yields `undefined` (no seed section in the prompt).
 */
export function normalizeConversationSeed(value: unknown): VoiceConversationTurn[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const cleaned: VoiceConversationTurn[] = [];
  for (const entry of value.slice(-MAX_SEED_TURNS)) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    if (item.role !== "user" && item.role !== "assistant") continue;
    const content = text(item.content, MAX_SEED_TURN_CHARS);
    if (!content) continue;
    cleaned.push({ role: item.role, content });
  }
  if (cleaned.length === 0) return undefined;
  let total = 0;
  const kept: VoiceConversationTurn[] = [];
  for (let i = cleaned.length - 1; i >= 0; i -= 1) {
    total += cleaned[i]!.content.length;
    if (total > MAX_SEED_TOTAL_CHARS) break;
    kept.push(cleaned[i]!);
  }
  kept.reverse();
  return kept.length > 0 ? kept : undefined;
}

/**
 * Newest assistant text in a normalized seed, for priming the deterministic
 * repeat fast path on a resumed session. The seed reaches the system prompt,
 * but "repeat that" is answered from session state before the model runs —
 * without this, a re-minted session has no last answer to repeat even
 * though the transcript shows one.
 */
export function lastSeededAssistantText(
  seed: VoiceConversationTurn[] | undefined,
): string | undefined {
  if (!seed) return undefined;
  for (let i = seed.length - 1; i >= 0; i -= 1) {
    if (seed[i]!.role === "assistant") return seed[i]!.content;
  }
  return undefined;
}

export function normalizePatientContext(value: unknown): PatientContext {
  const root = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const activeMedications = list(root.activeMedications, 25).flatMap((entry) => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const name = text(item.name, 120);
    return name
      ? [
          {
            name,
            dose: text(item.dose, 100),
            frequency: text(item.frequency, 160),
            startDate: text(item.startDate, 40),
          },
        ]
      : [];
  });
  const medicationHistory = list(root.medicationHistory, 50).flatMap((entry) => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const name = text(item.name, 120);
    return name
      ? [
          {
            name,
            dose: text(item.dose, 100),
            frequency: text(item.frequency, 160),
            startDate: text(item.startDate, 40),
            endDate: text(item.endDate, 40),
            status: text(item.status, 20),
          },
        ]
      : [];
  });
  const recentLabs = list(root.recentLabs, 100).flatMap((entry) => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const test = text(item.test, 120);
    const range =
      item.referenceRange && typeof item.referenceRange === "object"
        ? (item.referenceRange as Record<string, unknown>)
        : {};
    const referenceRange = {
      min: typeof range.min === "number" && Number.isFinite(range.min) ? range.min : undefined,
      max: typeof range.max === "number" && Number.isFinite(range.max) ? range.max : undefined,
    };
    return test && typeof item.value === "number" && Number.isFinite(item.value)
      ? [
          {
            test,
            value: item.value,
            unit: text(item.unit, 40),
            flag: text(item.flag, 20),
            date: text(item.date, 40),
            referenceRange,
          },
        ]
      : [];
  });
  const recentReports = list(root.recentReports, 12).flatMap((entry) => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const summary = reportFindings(item.summary);
    return summary
      ? [{ reportDate: text(item.reportDate, 40), sourceLab: text(item.sourceLab, 160), summary }]
      : [];
  });
  const upcomingAppointments = list(root.upcomingAppointments, 20).flatMap((entry) => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const date = text(item.date, 40);
    return date
      ? [
          {
            date,
            time: text(item.time, 30),
            providerName: text(item.providerName, 160),
            specialty: text(item.specialty, 120),
            appointmentType: text(item.appointmentType, 80),
          },
        ]
      : [];
  });
  const appointmentHistory = list(root.appointmentHistory, 20).flatMap((entry) => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const date = text(item.date, 40);
    return date
      ? [
          {
            date,
            time: text(item.time, 30),
            providerName: text(item.providerName, 160),
            specialty: text(item.specialty, 120),
            appointmentType: text(item.appointmentType, 80),
            status: text(item.status, 40),
          },
        ]
      : [];
  });
  const rawCounts =
    root.recordCounts && typeof root.recordCounts === "object"
      ? (root.recordCounts as Record<string, unknown>)
      : {};
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const recordCounts = {
    reportCount: count(rawCounts.reportCount),
    labCount: count(rawCounts.labCount),
    medicationCount: count(rawCounts.medicationCount),
    appointmentCount: count(rawCounts.appointmentCount),
  };
  const preferences =
    root.preferences && typeof root.preferences === "object"
      ? {
          locale: text((root.preferences as Record<string, unknown>).locale, 50),
          regionProfile: text((root.preferences as Record<string, unknown>).regionProfile, 50),
          dateFormat: text((root.preferences as Record<string, unknown>).dateFormat, 50),
        }
      : {};
  const conversationSeed = normalizeConversationSeed(root.conversationSeed);
  return {
    ...(conversationSeed ? { conversationSeed } : {}),
    displayName: text(root.displayName, 100),
    generatedAt: text(root.generatedAt, 40),
    preferences,
    recentLabs,
    recentReports,
    activeMedications,
    medicationHistory,
    upcomingAppointments,
    appointmentHistory,
    recordCounts,
  };
}

export interface PatientContextLimits {
  maxSeconds?: number;
  idleTimeoutSeconds?: number;
  remainingSeconds?: number;
}

function parseLimits(value: unknown): PatientContextLimits | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const safePositiveInt = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
  const maxSeconds = safePositiveInt(raw.maxSeconds);
  const idleTimeoutSeconds = safePositiveInt(raw.idleTimeoutSeconds);
  const remainingSeconds = safePositiveInt(raw.remainingSeconds);
  if (
    maxSeconds === undefined &&
    idleTimeoutSeconds === undefined &&
    remainingSeconds === undefined
  ) {
    return undefined;
  }
  return { maxSeconds, idleTimeoutSeconds, remainingSeconds };
}

export class NonRetryableContextError extends Error {
  readonly status?: number;
  readonly code?: string;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "NonRetryableContextError";
    this.status = status;
    this.code = code;
  }
}

function isRetryableContextStatus(status: number): boolean {
  return status === 408 || status === 502 || status === 503 || status === 504;
}

export async function fetchPatientContextWithLimits(
  env: PatientContextEnv,
  identity: { sessionId: string; capabilityToken: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<{ patientContext: PatientContext; limits?: PatientContextLimits }> {
  const endpoint = new URL("/api/voice/context", env.NEXT_ORIGIN);
  const body = JSON.stringify(identity);

  let lastError: unknown;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = crypto.randomUUID();
    const signed = await signServiceRequest(env.VOICE_SERVICE_SECRET, {
      timestamp,
      nonce,
      method: "POST",
      pathname: endpoint.pathname,
      body,
    });
    const timeout = AbortSignal.timeout(5_000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // P5: correlate the worker's call with the web app's logs and traces.
          "x-request-id": crypto.randomUUID(),
          "x-voice-timestamp": timestamp,
          "x-voice-nonce": nonce,
          "x-voice-signature": signed.signature,
        },
        body,
        // "manual", not "error": the Workers runtime rejects redirect:"error"
        // with a TypeError before dispatch. Manual surfaces 3xx as non-ok
        // below, preserving the fail-closed intent.
        redirect: "manual",
        signal: combinedSignal,
      });
      if (!response.ok) {
        let code: string | undefined;
        try {
          const payload = (await response.json()) as { code?: unknown };
          if (typeof payload?.code === "string") code = payload.code;
        } catch {
          // non-JSON error body
        }
        const retryable =
          isRetryableContextStatus(response.status) ||
          (response.status === 429 && code !== "VOICE_QUOTA_EXCEEDED");
        const err = retryable
          ? new Error(`patient context request failed (${response.status})`)
          : new NonRetryableContextError(
              `patient context request failed (${response.status})`,
              response.status,
              code,
            );
        if (attempt === 0 && retryable && !signal?.aborted) {
          lastError = err;
          continue;
        }
        throw err;
      }
      const declaredLength = Number(response.headers.get("content-length") ?? "0");
      if (declaredLength > MAX_CONTEXT_BYTES) throw new Error("patient context response too large");
      const raw = await response.text();
      if (encoder.encode(raw).byteLength > MAX_CONTEXT_BYTES) {
        throw new Error("patient context response too large");
      }
      const parsed = JSON.parse(raw) as {
        sessionId?: unknown;
        patientContext?: unknown;
        limits?: unknown;
      };
      if (parsed.sessionId !== identity.sessionId) {
        throw new Error("patient context session mismatch");
      }
      return {
        patientContext: normalizePatientContext(parsed.patientContext),
        limits: parseLimits(parsed.limits),
      };
    } catch (error) {
      lastError = error;
      if (attempt >= 1 || signal?.aborted) throw error;
      if (error instanceof NonRetryableContextError) throw error;
      if (error instanceof Error && /too large|session mismatch/.test(error.message)) throw error;
    }
  }
  throw lastError;
}

export async function fetchPatientContext(
  env: PatientContextEnv,
  identity: { sessionId: string; capabilityToken: string },
  signal?: AbortSignal,
): Promise<PatientContext> {
  const { patientContext } = await fetchPatientContextWithLimits(env, identity, signal);
  return patientContext;
}
