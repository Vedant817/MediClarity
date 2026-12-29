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
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

const ENV_KEYS = {
  voice: "FEATURE_VOICE",
  voiceVision: "FEATURE_VOICE_VISION",
  appointments: "FEATURE_APPOINTMENTS",
  medications: "FEATURE_MEDICATIONS",
  recordChat: "FEATURE_RECORD_CHAT",
  labApi: "FEATURE_LAB_API",
} as const;

export function isFeatureEnabled(name: FeatureName): boolean {
  return serverEnv[ENV_KEYS[name]] !== false;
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
