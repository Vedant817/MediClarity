/**
 * U07 possible-duplicate detection: after exact digest matching, a
 * photograph and a compressed copy of the same report produce
 * different file hashes but near-identical verified rows. When a new
 * upload strongly overlaps an existing report's rows, flag it for
 * human review (`possibleDuplicateOf`) — never merge automatically,
 * never disclose another profile's data (candidates are always
 * same-tenant, fetched by the caller under the caller's identity).
 */

export type DuplicateRow = {
  canonicalName?: string | null;
  test: string;
  value: number;
  unit?: string | null;
  original?: { value?: number | string | null; unit?: string | null } | null;
};

export type DuplicateCandidate = {
  id: string;
  rows: DuplicateRow[];
};

function rowKey(row: DuplicateRow): string {
  const name = (row.canonicalName || row.test).trim().toLowerCase();
  const value = row.original?.value ?? row.value;
  const unit = (row.original?.unit ?? row.unit ?? "").trim().toLowerCase();
  return `${name}|${value}|${unit}`;
}

const MIN_OVERLAP_ROWS = 3;
const MIN_OVERLAP_FRACTION = 0.5;

/**
 * The candidate with the strongest row overlap, or null. Requires at
 * least MIN_OVERLAP_ROWS shared (name, printed value, printed unit)
 * rows and at least half of the smaller row set — shared surnames,
 * similar dates or a single common analyte never qualify alone.
 * Ties break to the lexicographically smallest id for determinism.
 */
export function findPossibleDuplicate(
  newRows: DuplicateRow[],
  candidates: DuplicateCandidate[],
): string | null {
  if (newRows.length === 0) return null;
  const mine = new Set(newRows.map(rowKey));
  let best: { id: string; overlap: number } | null = null;
  for (const candidate of candidates) {
    if (candidate.id.length === 0 || candidate.rows.length === 0) continue;
    const theirs = new Set(candidate.rows.map(rowKey));
    let overlap = 0;
    for (const key of mine) {
      if (theirs.has(key)) overlap += 1;
    }
    const smaller = Math.min(mine.size, theirs.size);
    if (overlap < MIN_OVERLAP_ROWS || overlap < MIN_OVERLAP_FRACTION * smaller) continue;
    if (!best || overlap > best.overlap || (overlap === best.overlap && candidate.id < best.id)) {
      best = { id: candidate.id, overlap };
    }
  }
  return best?.id ?? null;
}
