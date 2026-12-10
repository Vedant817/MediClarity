// P6 T6.2 — the paywall moment.
//
// Free keeps unlimited single-report explanations up to the monthly cap. Once
// the record has enough history to be worth comparing (2 reports), trends,
// share links and the doctor packet are Pro, and the paywall is shown at the
// moment the user tries one.
//
// This module is client-safe on purpose: the UI and the route handlers share the
// same threshold and the same 402 shape. The server remains the enforcer; the
// UI gate is cosmetic.

/** Reports after which the comparison features are worth paying for. */
export const PAYWALL_REPORT_THRESHOLD = 2;

export const GATED_FEATURES = [
  "trends",
  "share",
  "packet",
  "medications",
  "education",
  "triage",
  "api",
  "voice",
  "chat",
] as const;

export type GatedFeature = (typeof GATED_FEATURES)[number];

export type EntitlementFlags = Partial<Record<GatedFeature, boolean>> & { plan?: string };

/** True when the feature is not entitled (and the paywall should be shown). */
export function needsPaywall(entitlements: EntitlementFlags, feature: GatedFeature): boolean {
  return entitlements[feature] !== true;
}

/** The paywall moment: enough history that a timeline would be valuable. */
export function paywallMomentReached(reportCount: number): boolean {
  return reportCount >= PAYWALL_REPORT_THRESHOLD;
}

/** The one 402 body every gated route returns. */
export function upgradeRequired(
  feature: GatedFeature,
  message = "This feature requires Pro",
): Response {
  return Response.json(
    { error: message, code: "upgrade_required", feature, upgradeUrl: "/pricing" },
    { status: 402 },
  );
}
