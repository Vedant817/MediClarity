// P10 (T10.1–T10.6): shared default-OFF feature flags and error guard.
// All expansion modules remain disabled unless explicitly enabled by verified config.
export const EXPANSION_FEATURE_NAMES = [
  "whatsapp",
  "translation",
  "radiologyExplainer",
  "prescriptionExplainer",
  "trendInsights",
  "insurancePacket",
  "dischargeSummary",
  "cultureAst",
] as const;

export type ExpansionFeatureName = (typeof EXPANSION_FEATURE_NAMES)[number];

/** Canonical defaults: every P10 expansion feature ships OFF. */
export const DEFAULT_EXPANSION_FLAGS: Readonly<Record<ExpansionFeatureName, boolean>> =
  Object.freeze({
    whatsapp: false,
    translation: false,
    radiologyExplainer: false,
    prescriptionExplainer: false,
    trendInsights: false,
    insurancePacket: false,
    dischargeSummary: false,
    cultureAst: false,
  });

export class ExpansionFeatureDisabledError extends Error {
  readonly feature: ExpansionFeatureName;
  constructor(feature: ExpansionFeatureName) {
    super(`Expansion feature "${feature}" is disabled (default OFF; see ADR-0038)`);
    this.name = "ExpansionFeatureDisabledError";
    this.feature = feature;
  }
}

export function assertExpansionEnabled(feature: ExpansionFeatureName, enabled = false): void {
  if (enabled !== true) {
    throw new ExpansionFeatureDisabledError(feature);
  }
}
