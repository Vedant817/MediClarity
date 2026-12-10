// P6 T6.3: per-analyte trend series, the delta view and the chronic bundles.
//
// Pure data and copy so the policy is testable without a renderer. The copy is
// deliberately limited to direction ("higher/lower than last time") and the
// range the lab printed ("within/outside the range printed by your lab").
// Nothing here interprets a value: no "normal", "concerning", "improving" or
// diagnostic wording ever comes out of this module.

export type TrendFlag = "normal" | "high" | "low" | "unknown";

/** The subset of a stored lab result a trend needs. */
export type TrendLab = {
  id: string;
  canonicalName: string;
  /** The name printed on the report. */
  test: string;
  value: number;
  unit?: string | null;
  ucumUnit?: string | null;
  canonicalValue?: number | null;
  refMin?: number | null;
  refMax?: number | null;
  original?: {
    value: number;
    unit?: string | null;
    refMin?: number | null;
    refMax?: number | null;
  } | null;
  flag: TrendFlag;
  /** The report's own date, ISO. */
  date: string;
  /** When the report was uploaded, ISO (distinct from the report date). */
  uploadedAt?: string | null;
  localCode?: string | null;
  loinc?: string | null;
};

export type TrendSeries = {
  key: string;
  /** The canonical analyte name. */
  name: string;
  /** `name`, disambiguated when several series share it. */
  label: string;
  /** The one unit every point of the series is stored in. */
  unit: string | null;
  /** Oldest first. */
  points: TrendLab[];
};

export const TREND_TIME_ZONE = "Asia/Kolkata";

/** `YYYY-MM-DD` for the day an instant falls on, in the given zone. */
export function dayInTimeZone(value: string | Date, timeZone = TREND_TIME_ZONE): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function analyteCode(lab: Pick<TrendLab, "localCode" | "loinc">): string {
  return lab.localCode ?? lab.loinc ?? "";
}

/**
 * Identity of a trend series: analyte name, stored unit, and the analyte code.
 *
 * The unit keeps a mmol/L point out of a mg/dL series. The code keeps
 * analytes that share a name and unit apart: fasting and post-meal glucose are
 * both "Glucose" in mg/dL, and plotting them together would show a jump that
 * is really a different test.
 */
export type SeriesIdentity = Pick<
  TrendLab,
  "canonicalName" | "unit" | "ucumUnit" | "localCode" | "loinc"
>;

export function seriesKeyOf(lab: SeriesIdentity): string {
  return `${lab.canonicalName}::${lab.ucumUnit ?? lab.unit ?? "unitless"}::${analyteCode(lab)}`;
}

function comparePoints(a: TrendLab, b: TrendLab): number {
  const day = dayInTimeZone(a.date).localeCompare(dayInTimeZone(b.date));
  if (day !== 0) return day;
  const instant = Date.parse(a.date) - Date.parse(b.date);
  if (instant !== 0) return instant;
  const uploaded = (Date.parse(a.uploadedAt ?? "") || 0) - (Date.parse(b.uploadedAt ?? "") || 0);
  if (uploaded !== 0) return uploaded;
  return a.id.localeCompare(b.id);
}

export function buildSeries(labs: TrendLab[]): TrendSeries[] {
  const groups = new Map<string, TrendLab[]>();
  for (const lab of labs) {
    const key = seriesKeyOf(lab);
    const group = groups.get(key);
    if (group) group.push(lab);
    else groups.set(key, [lab]);
  }

  const series = [...groups].map(([key, points]) => {
    const ordered = [...points].sort(comparePoints);
    const latest = ordered[ordered.length - 1];
    return {
      key,
      name: latest.canonicalName,
      label: latest.canonicalName,
      unit: latest.ucumUnit ?? latest.unit ?? null,
      points: ordered,
    };
  });

  // Two series can share a canonical name (glucose variants, legacy rows).
  // Qualify with the printed name, or the code when the printout is identical.
  const counts = new Map<string, number>();
  for (const item of series) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  for (const item of series) {
    if ((counts.get(item.name) ?? 0) < 2) continue;
    const latest = item.points[item.points.length - 1];
    const qualifier = latest.test !== item.name ? latest.test : analyteCode(latest) || item.key;
    item.label = `${item.name} (${qualifier})`;
  }

  return series.sort((a, b) => a.label.localeCompare(b.label));
}

function formatNumber(value: number): string {
  return String(Number(value.toFixed(2)));
}

function joinValue(value: number, unit: string | null): string {
  if (!unit) return formatNumber(value);
  return unit === "%" ? `${formatNumber(value)}%` : `${formatNumber(value)} ${unit}`;
}

function sameUnit(a?: string | null, b?: string | null): boolean {
  return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
}

/** The printed axis when both points share one printed unit, else the stored one. */
function comparableAxis(
  latest: TrendLab,
  previous: TrendLab,
): { latestValue: number; previousValue: number; unit: string | null; printed: boolean } {
  const printed =
    latest.original != null &&
    previous.original != null &&
    sameUnit(latest.original.unit, previous.original.unit);
  if (printed && latest.original && previous.original) {
    return {
      latestValue: latest.original.value,
      previousValue: previous.original.value,
      unit: latest.original.unit ?? null,
      printed: true,
    };
  }
  return {
    latestValue: latest.value,
    previousValue: previous.value,
    unit: latest.ucumUnit ?? latest.unit ?? null,
    printed: false,
  };
}

export type RangeStatus = "within" | "outside" | "no_range_printed";

export type TrendDelta = {
  direction: "higher" | "lower" | "unchanged";
  change: number;
  unit: string | null;
  from: string;
  to: string;
  headline: string;
  range: RangeStatus;
  rangeCopy: string;
};

function printedInterval(min: number | null, max: number | null, unit: string | null): string {
  const suffix = unit ? (unit === "%" ? "%" : ` ${unit}`) : "";
  if (min != null && max != null) return ` (${formatNumber(min)}–${formatNumber(max)}${suffix})`;
  if (min != null) return ` (at least ${formatNumber(min)}${suffix})`;
  if (max != null) return ` (at most ${formatNumber(max)}${suffix})`;
  return "";
}

/**
 * Latest versus previous result of one series, with the range status of the
 * latest point. Returns null until the series has two points.
 */
export function deltaFor(series: TrendSeries): TrendDelta | null {
  const latest = series.points[series.points.length - 1];
  const previous = series.points[series.points.length - 2];
  if (!latest || !previous) return null;

  const axis = comparableAxis(latest, previous);
  const change = axis.latestValue - axis.previousValue;
  const direction = change > 0 ? "higher" : change < 0 ? "lower" : "unchanged";
  const magnitude = formatNumber(Math.abs(change));
  const unitWord = axis.unit == null ? "" : axis.unit === "%" ? " points" : ` ${axis.unit}`;
  const detail = change === 0 ? "no change" : `${change > 0 ? "+" : "−"}${magnitude}${unitWord}`;
  const from = joinValue(axis.previousValue, axis.unit);
  const to = joinValue(axis.latestValue, axis.unit);
  const directionCopy =
    direction === "higher"
      ? "higher than last time"
      : direction === "lower"
        ? "lower than last time"
        : "unchanged since last time";
  const headline = `Since last test: ${series.name} ${from} → ${to} (${detail}), ${directionCopy}.`;

  // The range comes from the same axis as the displayed value, and only from
  // a range the report printed.
  const min = axis.printed ? (latest.original?.refMin ?? null) : (latest.refMin ?? null);
  const max = axis.printed ? (latest.original?.refMax ?? null) : (latest.refMax ?? null);
  const range: RangeStatus =
    min == null && max == null
      ? "no_range_printed"
      : (min != null && axis.latestValue < min) || (max != null && axis.latestValue > max)
        ? "outside"
        : "within";
  const interval = printedInterval(min, max, axis.unit);
  const rangeCopy =
    range === "no_range_printed"
      ? "Your lab printed no range for this result."
      : `${to} is ${range === "within" ? "within" : "outside"} the range printed by your lab${interval}.`;

  return { direction, change, unit: axis.unit, from, to, headline, range, rangeCopy };
}

// ---------------------------------------------------------------------------
// Chronic bundles
// ---------------------------------------------------------------------------

export type BundleRow = {
  label: string;
  series: TrendSeries | null;
};

type BundleAnalyte = { label: string; match: (lab: TrendLab) => boolean };

export type ChronicBundle = {
  id: string;
  label: string;
  analytes: BundleAnalyte[];
};

const byName =
  (pattern: RegExp): ((lab: TrendLab) => boolean) =>
  (lab) =>
    pattern.test(lab.canonicalName);

/** Glucose variants share a name; the code (or explicit printout words) decides. */
const glucose =
  (code: string, printout: RegExp): ((lab: TrendLab) => boolean) =>
  (lab) =>
    /^glucose$/i.test(lab.canonicalName) &&
    (lab.localCode === code || (lab.localCode == null && printout.test(lab.test)));

export const CHRONIC_BUNDLES: ChronicBundle[] = [
  {
    id: "diabetes",
    label: "Diabetes",
    analytes: [
      { label: "HbA1c", match: byName(/^hba1c$/i) },
      { label: "Glucose, fasting", match: glucose("MC-GLU-F", /\bfast|fbs\b/i) },
      { label: "Glucose, post meal", match: glucose("MC-GLU-PP", /\bpost|pp\b|2\s*h/i) },
    ],
  },
  {
    id: "thyroid",
    label: "Thyroid",
    analytes: [
      { label: "TSH", match: byName(/^tsh$/i) },
      { label: "Free T4", match: byName(/^ft4$/i) },
      { label: "Free T3", match: byName(/^ft3$/i) },
    ],
  },
  {
    id: "lipids",
    label: "Lipids",
    analytes: [
      { label: "Total cholesterol", match: byName(/^total cholesterol$/i) },
      { label: "LDL", match: byName(/^ldl cholesterol$/i) },
      { label: "HDL", match: byName(/^hdl cholesterol$/i) },
      { label: "Triglycerides", match: byName(/^triglycerides$/i) },
    ],
  },
  {
    id: "kidney",
    label: "Kidney",
    analytes: [
      { label: "Creatinine", match: byName(/^creatinine$/i) },
      { label: "eGFR", match: byName(/^egfr$/i) },
      { label: "Urea / BUN", match: byName(/^(urea|blood urea nitrogen)$/i) },
    ],
  },
  {
    id: "vitamins",
    label: "Vitamin D & B12",
    analytes: [
      { label: "Vitamin D", match: byName(/^vitamin d$/i) },
      { label: "Vitamin B12", match: byName(/^vitamin b12$/i) },
    ],
  },
];

/**
 * One row per analyte of a bundle. When several series match (legacy rows
 * without a code, a changed unit), the row shows the one with the newest
 * result; the rest stay reachable in the full analyte selector.
 */
export function bundleRows(bundleId: string, labs: TrendLab[]): BundleRow[] {
  const bundle = CHRONIC_BUNDLES.find((item) => item.id === bundleId);
  if (!bundle) return [];
  const series = buildSeries(labs);
  return bundle.analytes.map((analyte) => {
    const matching = series.filter((item) => analyte.match(item.points[item.points.length - 1]));
    matching.sort((a, b) =>
      comparePoints(b.points[b.points.length - 1], a.points[a.points.length - 1]),
    );
    return { label: analyte.label, series: matching[0] ?? null };
  });
}
