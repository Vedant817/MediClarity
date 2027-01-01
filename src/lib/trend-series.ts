// P6 T6.3: per-analyte trend series, the delta view and the chronic bundles.
//
// Pure data and copy so the policy is testable without a renderer. The copy is
// deliberately limited to direction ("higher/lower than last time") and the
// range the lab printed ("within/outside the range printed by your lab").
// Nothing here interprets a value: no "normal", "concerning", "improving" or
// diagnostic wording ever comes out of this module.

import { roundConvertedDisplay } from "./lab-display.ts";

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
  sourceLab?: string | null;
  refText?: string | null;
  /** R01 verdict: false = value not found on its own source row. */
  valueGrounded?: boolean | null;
  /** `not_provided` means the lab printed no range, whatever bounds exist. */
  referenceRangeSource?: "lab_provided" | "not_provided" | null;
};

export type TrendSeries = {
  key: string;
  /** The canonical analyte name. */
  name: string;
  /** `name`, disambiguated when several series share it. */
  label: string;
  /** The one unit every point of the series is stored in. */
  unit: string | null;
  /** Distinct printed units across the series' points (originals). */
  units: string[];
  /** True when printed units differ within the series or a same-named series uses another unit. */
  unitConflict: boolean;
  /** Oldest first. */
  points: TrendLab[];
};

export const TREND_TIME_ZONE = "Asia/Kolkata";

// Constructing an Intl.DateTimeFormat costs tens of microseconds; the trends
// page formats thousands of dates, so one formatter per zone is cached.
const DAY_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = DAY_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    DAY_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** `YYYY-MM-DD` for the day an instant falls on, in the given zone. */
export function dayInTimeZone(value: string | Date, timeZone = TREND_TIME_ZONE): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  // Asia/Kolkata is UTC+05:30 with no daylight saving, so a shift is exact
  // and avoids the formatter entirely (the trends hot path formats thousands
  // of dates). Any other zone uses Intl.
  if (timeZone === TREND_TIME_ZONE) {
    return new Date(date.valueOf() + 330 * 60_000).toISOString().slice(0, 10);
  }
  const parts = dayFormatter(timeZone).formatToParts(date);
  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year}-${month}-${day}`;
}

export function analyteCode(lab: Pick<TrendLab, "localCode" | "loinc">): string {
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
  "canonicalName" | "unit" | "ucumUnit" | "localCode" | "loinc" | "test"
>;

export function seriesKeyOf(lab: SeriesIdentity): string {
  // With a code, the code is the analyte identity. Without one, the printed
  // name is the only identity we have: fasting and post-meal glucose must not
  // merge just because both print "Glucose" in mg/dL.
  const qualifier = analyteCode(lab) || lab.test.trim().toLowerCase();
  return `${lab.canonicalName}::${lab.ucumUnit ?? lab.unit ?? "unitless"}::${qualifier}`;
}

function compareStrings(a: string, b: string): number {
  // Plain comparison: YYYY-MM-DD and opaque ids are ASCII, and localeCompare
  // is an order of magnitude slower inside a sort.
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePoints(a: TrendLab, b: TrendLab): number {
  const day = compareStrings(dayInTimeZone(a.date), dayInTimeZone(b.date));
  if (day !== 0) return day;
  const instant = Date.parse(a.date) - Date.parse(b.date);
  if (instant !== 0) return instant;
  const uploaded = (Date.parse(a.uploadedAt ?? "") || 0) - (Date.parse(b.uploadedAt ?? "") || 0);
  if (uploaded !== 0) return uploaded;
  return compareStrings(a.id, b.id);
}

/** One day string per point, so the sort comparator does no formatting. */
function orderPoints(points: TrendLab[]): TrendLab[] {
  return points
    .map((lab) => ({ lab, day: dayInTimeZone(lab.date) }))
    .sort((a, b) => {
      const day = compareStrings(a.day, b.day);
      if (day !== 0) return day;
      const instant = Date.parse(a.lab.date) - Date.parse(b.lab.date);
      if (instant !== 0) return instant;
      const uploaded =
        (Date.parse(a.lab.uploadedAt ?? "") || 0) - (Date.parse(b.lab.uploadedAt ?? "") || 0);
      if (uploaded !== 0) return uploaded;
      return compareStrings(a.lab.id, b.lab.id);
    })
    .map((item) => item.lab);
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
    const ordered = orderPoints(points);
    const latest = ordered[ordered.length - 1];
    const units = [
      ...new Set(
        ordered
          .map((pt) => (pt.original?.unit ?? pt.unit ?? "").trim())
          .filter((u) => u.length > 0),
      ),
    ].sort();
    return {
      key,
      name: latest.canonicalName,
      label: latest.canonicalName,
      unit: latest.ucumUnit ?? latest.unit ?? null,
      units,
      unitConflict: units.length > 1,
      points: ordered,
    };
  });
  // Same canonical name split across series by unit = cross-report conflict.
  const byName = new Map<string, typeof series>();
  for (const item of series) {
    const group = byName.get(item.name) ?? [];
    group.push(item);
    byName.set(item.name, group);
  }
  for (const group of byName.values()) {
    // Only a genuine unit difference counts: fasting vs post-meal glucose
    // share a name and unit but are distinct series (different qualifier)
    // and must not be flagged as a unit conflict (Clinical recheck2).
    const distinctUnits = new Set(group.map((item) => item.unit ?? "unitless"));
    if (group.length > 1 && distinctUnits.size > 1) {
      for (const item of group) item.unitConflict = true;
    }
  }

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
  // R06: significant-digit rounding shared with lab-display. Plain
  // toFixed(2) rendered 0.001/0.004 (and their +0.003 delta) as "0"
  // while the direction still claimed a change.
  return String(roundConvertedDisplay(value));
}

function joinValue(value: number, unit: string | null): string {
  if (!unit) return formatNumber(value);
  return unit === "%" ? `${formatNumber(value)}%` : `${formatNumber(value)} ${unit}`;
}

/**
 * The delta always uses the stored axis: `value`, `unit`, `refMin` and
 * `refMax` were normalized together, so a value is only ever compared with a
 * range in its own unit. The printed values stay visible in the table (and in
 * the chart tooltip), where each row can carry its own unit.
 */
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
function intervalSignature(point: TrendLab): string {
  if (point.referenceRangeSource === "not_provided") return "none";
  return `${point.refMin ?? "?"}-${point.refMax ?? "?"}`;
}

/**
 * T03 context disclosures for one series: laboratory and printed-range
 * changes across its points. Method/specimen are not stored on labs
 * today (1B remainder); lab/interval/unit changes are what can be
 * shown honestly — never silently extend one lab's range over another
 * lab's results.
 */
export function seriesContextNotes(series: TrendSeries): string[] {
  const notes: string[] = [];
  const labs = [
    ...new Set(
      series.points.map((p) => p.sourceLab?.trim()).filter((name): name is string => Boolean(name)),
    ),
  ];
  if (labs.length > 1) {
    notes.push(
      `Laboratory changed during this series (${labs.join(" → ")}). Ranges and methods may differ — treat changes across laboratories with caution.`,
    );
  }
  if (new Set(series.points.map(intervalSignature)).size > 1) {
    notes.push(
      "The printed reference range changed during this series. Each point keeps its own report's range.",
    );
  }
  if (series.points.some((p) => p.valueGrounded === false)) {
    notes.push("Some values in this series could not be verified against their printed reports.");
  }
  if (hasUnorderedSameDayPair(series.points)) {
    notes.push(
      "More than one result falls on the same day; their order within the day is unknown.",
    );
  }
  return notes;
}

/**
 * T05: two points share a Kolkata calendar day and neither carries a
 * real time-of-day (both sit exactly at UTC midnight, the shape of
 * date-only lab dates). Their collection order cannot be known from
 * the stored data, so no later/earlier claim may be made between them.
 */
export function isUnorderedSameDayPair(a: TrendLab, b: TrendLab): boolean {
  if (dayInTimeZone(a.date) !== dayInTimeZone(b.date)) return false;
  const midnight = (value: string) => {
    const t = new Date(value).valueOf();
    return Number.isFinite(t) && t % 86_400_000 === 0;
  };
  return midnight(a.date) && midnight(b.date);
}

export function hasUnorderedSameDayPair(points: TrendLab[]): boolean {
  for (let i = 1; i < points.length; i += 1) {
    if (isUnorderedSameDayPair(points[i - 1], points[i])) return true;
  }
  return false;
}

/**
 * T09: break-before flags for chart rendering. A gap breaks the line
 * only when it is both absolutely long (>90 days) and disproportionate
 * (>3× the median gap of this series), so routine annual testing
 * stays one honest line while a long silence does not pretend
 * continuity.
 */
export function segmentBreaks(points: Array<{ date: string }>): boolean[] {
  const times = points.map((p) => new Date(p.date).valueOf());
  const diffs = times
    .slice(1)
    .map((t, i) => t - times[i])
    .filter((d) => d > 0);
  if (diffs.length < 2) return points.map(() => false);
  const sorted = [...diffs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const threshold = Math.max(90 * 86_400_000, 3 * median);
  return points.map((_, i) => i > 0 && times[i] - times[i - 1] > threshold);
}

/** T10: plain-language state word for a point, independent of color. */
export function pointStateLabel(point: {
  valueGrounded?: boolean | null;
  confidence?: string | null;
}): string {
  if (point.valueGrounded === false) return "needs review";
  if (point.confidence === "corrected") return "corrected by you";
  return "verified against the report";
}

export function deltaFor(series: TrendSeries): TrendDelta | null {
  const latest = series.points[series.points.length - 1];
  const previous = series.points[series.points.length - 2];
  if (!latest || !previous) return null;
  // T03/R01: an unverified value never produces a computed change.
  if (latest.valueGrounded === false || previous.valueGrounded === false) return null;
  // T05: same-day pairs with no time-of-day have no known order — a
  // "since last test" claim between them would be invented sequence.
  if (isUnorderedSameDayPair(previous, latest)) return null;

  const unit = latest.ucumUnit ?? latest.unit ?? null;
  const change = latest.value - previous.value;
  const direction = change > 0 ? "higher" : change < 0 ? "lower" : "unchanged";
  const magnitude = formatNumber(Math.abs(change));
  const unitWord = unit == null ? "" : unit === "%" ? " points" : ` ${unit}`;
  const detail = change === 0 ? "no change" : `${change > 0 ? "+" : "−"}${magnitude}${unitWord}`;
  const from = joinValue(previous.value, unit);
  const to = joinValue(latest.value, unit);
  const directionCopy =
    direction === "higher"
      ? "higher than last time"
      : direction === "lower"
        ? "lower than last time"
        : "unchanged since last time";
  const labChanged =
    Boolean(latest.sourceLab?.trim()) &&
    Boolean(previous.sourceLab?.trim()) &&
    latest.sourceLab?.trim() !== previous.sourceLab?.trim();
  const headline = `Since last test: ${series.name} ${from} → ${to} (${detail}), ${directionCopy}${labChanged ? ". Laboratory changed since the previous result — ranges may not be comparable" : ""}.`;

  // Only a range the report printed counts; a `not_provided` row's stray
  // bounds are never shown (same policy as src/lib/range-display.ts).
  const provided = latest.referenceRangeSource !== "not_provided";
  const min = provided ? (latest.refMin ?? null) : null;
  const max = provided ? (latest.refMax ?? null) : null;
  const range: RangeStatus =
    min == null && max == null
      ? "no_range_printed"
      : (min != null && latest.value < min) || (max != null && latest.value > max)
        ? "outside"
        : "within";
  const interval = printedInterval(min, max, unit);
  const rangeCopy =
    range === "no_range_printed"
      ? "Your lab printed no range for this result."
      : `${to} is ${range === "within" ? "within" : "outside"} the range printed by your lab${interval}.`;

  return { direction, change, unit, from, to, headline, range, rangeCopy };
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
