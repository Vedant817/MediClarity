// Pure, dependency-free voice context compaction helper.
// Keeps serialized patient context under 56 KiB (8 KiB headroom below the
// Cloudflare Worker's 64 KiB cap) while preserving recordCounts, active
// medications, upcoming appointments, and newest abnormal/critical labs.
// (The optional conversationSeed is attached after compaction by the voice
// context route, which byte-fits it against the remaining worker-cap
// headroom via fitConversationSeedWithinBudget below.)

import type { VoiceConversationTurn } from "./voice-conversation-seed.ts";

export const MAX_COMPACTED_CONTEXT_BYTES = 56 * 1024;
/** The worker rejects context responses over 64 KiB (MAX_CONTEXT_BYTES). */
export const MAX_WORKER_CONTEXT_BYTES = 64 * 1024;
// Headroom reserved inside that cap for the response envelope around
// patientContext (sessionId, limits, wrapper keys) when byte-fitting a seed.
const SEED_FIT_MARGIN_BYTES = 1024;
// Mirrors VOICE_CONVERSATION_SEED_MAX_TOTAL_CHARS (voice-conversation-seed)
// and MAX_SEED_TOTAL_CHARS (worker): the route's seed is already sanitized
// to those caps, and this re-check keeps the char bound if that ever changes.
const SEED_FIT_TOTAL_CHARS = 6_000;

export interface VoiceContextPayload {
  conversationSeed?: VoiceConversationTurn[];
  generatedAt: string;
  displayName: string | null;
  preferences: { locale: string; regionProfile: string; dateFormat: string };
  recentReports: Array<{
    summary: string | null;
    reportDate: string | null;
    sourceLab: string | null;
  }>;
  recentLabs: Array<{
    test: string | null;
    value: number;
    unit: string | null;
    referenceRange: { min: number | null; max: number | null };
    flag: string;
    date: string;
  }>;
  recordCounts: {
    reportCount: number;
    labCount: number;
    medicationCount: number;
    appointmentCount: number;
  };
  medicationHistory: Array<{
    name: string | null;
    dose: string | null;
    frequency: string | null;
    startDate: string | null;
    endDate: string | null;
    status: string;
  }>;
  activeMedications: Array<{
    name: string | null;
    dose: string | null;
    frequency: string | null;
    startDate: string | null;
  }>;
  appointmentHistory: Array<{
    providerName: string | null;
    specialty: string | null;
    appointmentType: string | null;
    date: string;
    time: string;
    status: string | null;
  }>;
  upcomingAppointments: Array<{
    providerName: string | null;
    specialty: string | null;
    appointmentType: string | null;
    date: string;
    time: string;
  }>;
}

const encoder = new TextEncoder();

function byteLengthOf(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

export function compactVoiceContext(
  context: VoiceContextPayload,
  maxBytes = MAX_COMPACTED_CONTEXT_BYTES,
): VoiceContextPayload {
  if (byteLengthOf(context) <= maxBytes) return context;

  const working: VoiceContextPayload = {
    ...context,
    recentReports: context.recentReports.map((r) => ({ ...r })),
    recentLabs: context.recentLabs.map((l) => ({ ...l })),
    medicationHistory: context.medicationHistory.map((m) => ({ ...m })),
    activeMedications: context.activeMedications.map((m) => ({ ...m })),
    appointmentHistory: context.appointmentHistory.map((a) => ({ ...a })),
    upcomingAppointments: context.upcomingAppointments.map((a) => ({ ...a })),
  };

  // Pass 1: shorten report summaries.
  for (const cap of [1_000, 600, 350]) {
    if (byteLengthOf(working) <= maxBytes) return working;
    working.recentReports = working.recentReports.map((report) => ({
      ...report,
      summary: report.summary ? report.summary.slice(0, cap) : null,
    }));
  }

  // Pass 2: trim older historical appointments and medications first.
  while (working.appointmentHistory.length > 5 && byteLengthOf(working) > maxBytes) {
    working.appointmentHistory.pop();
  }
  while (working.medicationHistory.length > 10 && byteLengthOf(working) > maxBytes) {
    working.medicationHistory.pop();
  }

  // Pass 3: keep abnormal/critical labs and trim oldest normal labs.
  if (byteLengthOf(working) > maxBytes) {
    const abnormal = working.recentLabs.filter(
      (lab) => lab.flag === "high" || lab.flag === "low" || lab.flag === "critical",
    );
    const normal = working.recentLabs.filter(
      (lab) => lab.flag !== "high" && lab.flag !== "low" && lab.flag !== "critical",
    );
    while (normal.length > 0 && byteLengthOf(working) > maxBytes) {
      normal.pop();
      working.recentLabs = [...abnormal, ...normal];
    }
  }

  // Pass 4: trim oldest reports down to the newest 2.
  while (working.recentReports.length > 2 && byteLengthOf(working) > maxBytes) {
    working.recentReports.pop();
  }

  // Pass 5: final cap on labs if still oversized.
  while (working.recentLabs.length > 25 && byteLengthOf(working) > maxBytes) {
    working.recentLabs.pop();
  }
  return working;
}

/**
 * Byte-fit a sanitized conversation seed against the worker's 64 KiB cap.
 * The base context is already compacted to 56 KiB, but a seed at its char
 * caps (12 turns × 500 chars) can carry far more UTF-8 bytes than chars
 * (e.g. Devanagari/emoji turns), which would push the whole response over
 * the worker cap and fail the context fetch. Budget is
 * 65536 − byteLength(serialized base) − margin; oldest seeded turns are
 * dropped first (newest contiguous suffix wins), and the existing
 * 6,000-char total cap also applies. Returns `undefined` when nothing fits.
 */
export function fitConversationSeedWithinBudget(
  context: VoiceContextPayload,
  seed: VoiceConversationTurn[] | undefined,
): VoiceConversationTurn[] | undefined {
  if (!seed || seed.length === 0) return undefined;
  const budgetBytes = MAX_WORKER_CONTEXT_BYTES - byteLengthOf(context) - SEED_FIT_MARGIN_BYTES;
  if (budgetBytes <= 0) return undefined;
  // JSON overhead of the `"conversationSeed":[…]` wrapper itself.
  let usedBytes = encoder.encode('"conversationSeed":[]').byteLength;
  let usedChars = 0;
  const kept: VoiceConversationTurn[] = [];
  for (let i = seed.length - 1; i >= 0; i -= 1) {
    const turn = seed[i]!;
    const turnBytes = byteLengthOf(turn) + (kept.length > 0 ? 1 : 0);
    if (
      usedBytes + turnBytes > budgetBytes ||
      usedChars + turn.content.length > SEED_FIT_TOTAL_CHARS
    ) {
      break;
    }
    usedBytes += turnBytes;
    usedChars += turn.content.length;
    kept.push(turn);
  }
  kept.reverse();
  return kept.length > 0 ? kept : undefined;
}
