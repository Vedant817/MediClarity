// P4 T4.8 — the disclaimer system, in one place.
//
// Non-negotiable N4: every patient-facing AI surface carries the
// information-only disclaimer. Hand-copied strings are why surfaces shipped
// without one: nothing fails when a paragraph is missing. Every surface imports
// from here, and tests/disclaimer-coverage.test.mjs pins the surface list.
//
// The copy is deliberately plain and never reassuring. "Not medical advice"
// stays in every health variant; emergency numbers live in the triage and
// critical-value copy, not here.
import { NO_RANGE_COPY } from "./range-display.ts";

export const DISCLAIMER_BASE = "For information only, not medical advice.";

export const DISCLAIMER_VARIANTS = [
  "summary",
  "chat",
  "share",
  "packet",
  "voice",
  "email",
  "api",
  "triage",
  "meds",
  "learn",
  "trends",
  "reports",
  "scheduler",
] as const;

export type DisclaimerVariant = (typeof DISCLAIMER_VARIANTS)[number];

const COPY: Record<DisclaimerVariant, string> = {
  summary:
    "For information only, not medical advice. Discuss results and reference ranges with a qualified clinician.",
  chat: "For information only, not medical advice. A qualified clinician should interpret these results in your full clinical context.",
  share:
    "For information only, not medical advice. A qualified clinician should interpret these results in your full clinical context.",
  packet:
    "For information only, not medical advice or diagnosis. Verify all rows against the source report.",
  voice: DISCLAIMER_BASE,
  email: DISCLAIMER_BASE,
  api: DISCLAIMER_BASE,
  triage: "For information only, not medical advice or a diagnosis.",
  meds: "For information only, not medical advice. This is not a prescription or a complete interaction checker.",
  learn: "For information only, not medical advice. These cards do not diagnose a condition.",
  trends:
    "For information only, not medical advice. Discuss results and reference ranges with a qualified clinician.",
  reports:
    "For information only, not medical advice or diagnosis. Verify structured rows against the original report and consult a qualified clinician.",
  scheduler: DISCLAIMER_BASE,
};

/** The canonical text for a surface. */
export function aiDisclaimer(variant: DisclaimerVariant = "api"): string {
  return COPY[variant];
}

/** The notice that explains the no-range policy; kept verbatim with the range. */
export function rangeDisclaimer(): string {
  return `Where the laboratory printed no reference interval, MediClarity shows "${NO_RANGE_COPY}" rather than guessing one.`;
}

/**
 * Server-side guard for model output: append the disclaimer when the model
 * omitted it. Used on every raw-text response (summary, chat, translate, API).
 */
export function ensureDisclaimer(text: string, variant: DisclaimerVariant = "api"): string {
  const notice = aiDisclaimer(variant);
  if (text.toLowerCase().includes(notice.toLowerCase())) return text;
  // Also accept a model that wrote the base sentence in its own words only if
  // it actually contains the base sentence; anything else gets the full notice.
  const trimmed = text.trimEnd();
  return trimmed ? `${trimmed}\n\n${notice}` : notice;
}
