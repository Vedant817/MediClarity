// Feature gate for the one surviving expansion module (translation-mask,
// used live by /api/translate). Default OFF: callers must pass enabled.
export type ExpansionFeatureName = "translation";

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
