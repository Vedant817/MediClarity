// Secondary-feature flags (Goal 2/7 gap E, ADR-0016).
//
// The core wedge (upload -> structured source-linked results -> trends ->
// share/doctor packet) is never flag-gated. Secondary surfaces (voice,
// appointments, medications, record chat, Lab API) sit behind these
// switches so any of them can be disabled in production without a deploy
// if it ever degrades the wedge. Defaults preserve current behavior.

import { serverEnv } from "./env.ts";

export const FEATURE_NAMES = [
  "voice",
  "voiceVision",
  "appointments",
  "medications",
  "recordChat",
  "labApi",
  "visitPreparation",
  "healthTimeline",
  "glossary",
  "healthTasks",
  "languageAccess",
  "familyVault",
  "documentOrganizer",
  "emergencyCard",
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

const ENV_KEYS = {
  voice: "FEATURE_VOICE",
  voiceVision: "FEATURE_VOICE_VISION",
  appointments: "FEATURE_APPOINTMENTS",
  medications: "FEATURE_MEDICATIONS",
  recordChat: "FEATURE_RECORD_CHAT",
  labApi: "FEATURE_LAB_API",
  visitPreparation: "FEATURE_VISIT_PREPARATION",
  healthTimeline: "FEATURE_HEALTH_TIMELINE",
  glossary: "FEATURE_GLOSSARY",
  healthTasks: "FEATURE_HEALTH_TASKS",
  languageAccess: "FEATURE_LANGUAGE_ACCESS",
  familyVault: "FEATURE_FAMILY_VAULT",
  documentOrganizer: "FEATURE_DOCUMENT_ORGANIZER",
  emergencyCard: "FEATURE_EMERGENCY_CARD",
} as const;

export function isFeatureEnabled(name: FeatureName): boolean {
  const value = serverEnv[ENV_KEYS[name]];
  // Stage-3/4/5 capabilities (visitPreparation, healthTimeline, glossary,
  // healthTasks, languageAccess, familyVault, documentOrganizer,
  // emergencyCard) are default-OFF per the reliability plan: only an
  // explicit FEATURE_<NAME>=true enables them. Legacy defaults on.
  if (
    name === "visitPreparation" ||
    name === "healthTimeline" ||
    name === "glossary" ||
    name === "healthTasks" ||
    name === "languageAccess" ||
    name === "familyVault" ||
    name === "documentOrganizer" ||
    name === "emergencyCard"
  )
    return value === true;
  return value !== false;
}

/**
 * Whether the enrichment LLM call may run at all (SysCrit delta):
 * the medications flag is the master switch - education entitlement
 * alone must not reopen the call when the flag is off (Pro/Lab both
 * carry education: true). Pure so the bypass stays unit-pinned.
 */
export function shouldRunEnrichment(entitlements: {
  medications?: boolean;
  education?: boolean;
}): boolean {
  return (
    isFeatureEnabled("medications") && Boolean(entitlements.medications || entitlements.education)
  );
}

export function featureDisabledResponse(name: FeatureName): Response {
  return Response.json({ error: "feature_disabled", feature: name }, { status: 404 });
}
