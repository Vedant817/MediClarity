// Pure, dependency-free voice context compaction helper.
// Keeps serialized patient context under 56 KiB (8 KiB headroom below the
// Cloudflare Worker's 64 KiB cap) while preserving recordCounts, active
// medications, upcoming appointments, and newest abnormal/critical labs.
// (The optional conversationSeed is attached after compaction by the voice
// context route, so it never counts against this budget here.)

import type { VoiceConversationTurn } from "./voice-conversation-seed.ts";

export const MAX_COMPACTED_CONTEXT_BYTES = 56 * 1024;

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
