// P10 (T10.11): default-OFF descriptive-only longitudinal trend statistics.
// Never predicts disease, diagnoses, or advises changing treatment. Refuses mixed units.
import { aiDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

export interface TrendPoint {
  readonly value: number;
  readonly unit: string;
  readonly recordedAt: string; // ISO timestamp or date
}

export interface DescriptiveTrendSummary {
  readonly count: number;
  readonly unit: string;
  readonly earliestValue: number;
  readonly latestValue: number;
  readonly minValue: number;
  readonly maxValue: number;
  readonly absoluteDelta: number;
  readonly direction: "higher" | "lower" | "unchanged";
  readonly slopePerDay: number | null;
  readonly note: string;
  readonly disclaimer: string;
}

export function summarizeDescriptiveTrend(
  points: readonly TrendPoint[],
  options: { enabled?: boolean } = {},
): DescriptiveTrendSummary {
  assertExpansionEnabled("trendInsights", options.enabled ?? false);
  if (points.length < 2) {
    throw new Error("At least 2 same-unit data points are required for a trend summary");
  }
  const unitSet = new Set(points.map((p) => p.unit.trim()));
  if (unitSet.size !== 1 || unitSet.has("")) {
    throw new Error("Cannot compute trend summary across missing or mismatched units");
  }
  const parsed = points.map((p) => {
    const ms = Date.parse(p.recordedAt);
    if (!Number.isFinite(ms) || !Number.isFinite(p.value)) {
      throw new Error("Trend points require finite numeric values and valid dates");
    }
    return { value: p.value, ms };
  });
  parsed.sort((a, b) => a.ms - b.ms);
  const first = parsed[0];
  const last = parsed[parsed.length - 1];
  const values = parsed.map((p) => p.value);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const absoluteDelta = Number((last.value - first.value).toFixed(6));
  const elapsedDays = (last.ms - first.ms) / 86_400_000;
  const slopePerDay = elapsedDays > 0 ? Number((absoluteDelta / elapsedDays).toFixed(6)) : null;
  const direction: DescriptiveTrendSummary["direction"] =
    absoluteDelta > 0 ? "higher" : absoluteDelta < 0 ? "lower" : "unchanged";
  const unit = points[0].unit.trim();
  const note = `Descriptive summary of recorded values only: across ${parsed.length} readings in ${unit}, the latest value (${last.value}) is ${direction === "unchanged" ? "equal to" : `${Math.abs(absoluteDelta)} ${unit} ${direction} than`} the earliest value (${first.value}). This does not predict or diagnose any condition.`;

  return {
    count: parsed.length,
    unit,
    earliestValue: first.value,
    latestValue: last.value,
    minValue,
    maxValue,
    absoluteDelta,
    direction,
    slopePerDay,
    note,
    disclaimer: aiDisclaimer("trends"),
  };
}
