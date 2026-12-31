/**
 * Report-date derivation (wave-1 strong QA W15) and the one
 * calendar-day rule (R07): ingest historically took reportDate ONLY
 * from the upload form, so a report whose printed date was never typed
 * into the form stored no reportDate — chat cited the upload date
 * while reminders (reading lab dates) showed the printed one. The
 * extractor's per-lab dates come from the document; their modal (most
 * frequent) date is the document's report date. Ties break to the
 * earliest date; unparseable values are ignored.
 *
 * Calendar rules (R07): a date-only value must be a real calendar day
 * (`2026-02-30` is rejected, never rolled into March); ambiguous
 * locale formats (`02/03/2026`) are never guessed at; an instant
 * resolves to its Asia/Kolkata calendar day — the same display zone
 * trends already use — so web, packet and PDF agree on the day.
 */
import { dayInTimeZone } from "./trend-series.ts";

function strictDateParts(raw: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(raw);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  return { y, m, d };
}

/**
 * `YYYY-MM-DD` calendar day for a stored date-ish value, or "" when
 * the value is not a real, unambiguous date. Date-only strings keep
 * their literal day; instants/dates resolve in Asia/Kolkata.
 */
export function calendarDay(value: string | number | Date | null | undefined): string {
  if (value == null) return "";
  if (value instanceof Date) return dayInTimeZone(value);
  if (typeof value === "number") {
    return Number.isFinite(value) ? dayInTimeZone(new Date(value)) : "";
  }
  const raw = value.trim();
  if (!raw || !strictDateParts(raw)) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const instant = new Date(raw);
  return Number.isNaN(instant.valueOf()) ? "" : dayInTimeZone(instant);
}

export function modalExtractedReportDate(
  labs: ReadonlyArray<{ reportDate?: string | null }> | null | undefined,
): string | null {
  if (!labs?.length) return null;
  const counts = new Map<string, number>();
  for (const lab of labs) {
    const raw = lab.reportDate?.trim();
    if (!raw) continue;
    const day = calendarDay(raw);
    if (!day) continue;
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [day, count] of counts) {
    if (count > bestCount || (count === bestCount && best !== null && day < best)) {
      best = day;
      bestCount = count;
    }
  }
  return best;
}
