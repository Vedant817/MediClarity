// P6 T6.4: retest reminder scheduling.
//
// Pure date math on IST calendar days. Asia/Kolkata is UTC+05:30 with no
// daylight saving, so a fixed offset is exact and a day is always 24 hours.
// Intervals are the user's presets (3/6/12 months), never medical advice: the
// product frames them as "the reminder you set".

export const RETEST_INTERVALS = [3, 6, 12] as const;
export type RetestInterval = (typeof RETEST_INTERVALS)[number];

export const IST_OFFSET_MINUTES = 330;

/** Quiet hours in IST: reminders go out only between these hours. */
export const SEND_WINDOW = { startHour: 9, endHour: 21 } as const;

export type Bundle = { id: string; label: string; analytes: string[] };

/**
 * The chronic bundles a reminder can follow. `analytes` are canonical analyte
 * names from the curated table; a retest is "due" from the newest report that
 * contains any of them.
 */
export const RETEST_BUNDLES: Bundle[] = [
  { id: "diabetes", label: "Diabetes", analytes: ["HbA1c", "Glucose"] },
  {
    id: "thyroid",
    label: "Thyroid",
    analytes: ["TSH", "FT4", "FT3"],
  },
  {
    id: "lipids",
    label: "Lipids",
    analytes: ["Total Cholesterol", "LDL Cholesterol", "HDL Cholesterol", "Triglycerides"],
  },
  {
    id: "kidney",
    label: "Kidney",
    analytes: ["Creatinine", "eGFR", "Blood Urea Nitrogen", "Urea"],
  },
  { id: "vitamins", label: "Vitamin D & B12", analytes: ["Vitamin D", "Vitamin B12"] },
];

export function bundleById(id: string): Bundle | null {
  return RETEST_BUNDLES.find((bundle) => bundle.id === id) ?? null;
}

/** `YYYY-MM-DD` and `YYYY-MM-DD` only; anything else fails closed. */
export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function istDay(instant: Date): string {
  return new Date(instant.valueOf() + IST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

export function istClock(instant: Date): { day: string; hour: number; minute: number } {
  const shifted = new Date(instant.valueOf() + IST_OFFSET_MINUTES * 60_000);
  return {
    day: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/**
 * Adds calendar months, clamping to the target month's last day:
 * 2026-01-31 + 1 month = 2026-02-28, 2024-01-31 = 2024-02-29.
 */
export function addMonthsClamped(day: string, months: number): string {
  if (!isCalendarDay(day)) throw new Error(`Not a calendar day: ${day}`);
  if (!Number.isInteger(months)) throw new Error(`Not whole months: ${months}`);
  const [year, month, date] = day.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const clamped = Math.min(date, lastDay);
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(clamped).padStart(2, "0")}`;
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  if (!isCalendarDay(from) || !isCalendarDay(to)) throw new Error("Not a calendar day");
  return Math.round(
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000,
  );
}

/** The day the retest becomes due: the newest report day plus the interval. */
export function nextRetestDay(newestReportDay: string, intervalMonths: number): string {
  return addMonthsClamped(newestReportDay, intervalMonths);
}

export function isRetestDue(nextDay: string, now: Date): boolean {
  return isCalendarDay(nextDay) && nextDay <= istDay(now);
}

/**
 * Whether an email may be sent now, and when the window next opens.
 * The window is [09:00, 21:00) IST.
 */
export function sendWindow(
  now: Date,
  window: { startHour: number; endHour: number } = SEND_WINDOW,
): { allowed: boolean; nextAllowedAt: Date | null } {
  const { day, hour, minute } = istClock(now);
  const minutes = hour * 60 + minute;
  if (minutes >= window.startHour * 60 && minutes < window.endHour * 60) {
    return { allowed: true, nextAllowedAt: null };
  }
  const [year, month, date] = day.split("-").map(Number);
  const startUtcMinutes = window.startHour * 60 - IST_OFFSET_MINUTES;
  const base = Date.UTC(year, month - 1, date) + startUtcMinutes * 60_000;
  const nextAllowedAt =
    minutes < window.startHour * 60 ? new Date(base) : new Date(base + 86_400_000);
  return { allowed: false, nextAllowedAt };
}
