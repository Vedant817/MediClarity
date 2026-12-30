/**
 * Derive a report's date from the document itself (wave-1 strong QA W15):
 * ingest historically took reportDate ONLY from the upload form, so a
 * report whose printed date ("Report Date: 15-Dec-2026") was never typed
 * into the form stored no reportDate — chat cited the upload date while
 * reminders (reading lab dates) showed the printed one. The extractor's
 * per-lab dates come from the document; their modal (most frequent) date
 * is the document's report date. Ties break to the earliest date;
 * unparseable values are ignored. Returns an ISO day (YYYY-MM-DD) or null.
 */
export function modalExtractedReportDate(
  labs: ReadonlyArray<{ reportDate?: string | null }> | null | undefined,
): string | null {
  if (!labs?.length) return null;
  const counts = new Map<string, number>();
  for (const lab of labs) {
    const raw = lab.reportDate?.trim();
    if (!raw) continue;
    // Same unambiguous-date rule as finiteDate in labs.ts (Codex P2 on
    // PR #48): locale formats like 01/02/2026 are never guessed at.
    if (!/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)) continue;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) continue;
    const day = parsed.toISOString().slice(0, 10);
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
