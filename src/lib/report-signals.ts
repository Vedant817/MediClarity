// Goal 5/7 upload trust signals: deterministic, text-only checks over
// extracted report text. No diagnosis, no inference beyond presence.

const NAME_PATTERNS = [
  // Patient-labeled only: a bare "Name:" label hijacks lab/clinic names
  // (Tech F3). Newline after the colon is allowed (OCR line breaks);
  // name tokens themselves stay on one line.
  /\bpatient(?:\s+name)?\s*[:\-]\s*(?!(?:age|sex|gender|date|name|patient|lab|report|by|dob|mrn|uhid|address|mobile|phone|email|ref(?:erence)?(?:\s+no)?|doctor|physician)(?![a-zA-Z]))([A-Z][a-zA-Z.'\-]+(?:[ \t]+[A-Z][a-zA-Z.'\-]+){0,3})/i,
  /\bname\s+of\s+(?:the\s+)?patient\s*[:\-]\s*(?!(?:age|sex|gender|date|name|patient|lab|report|by|dob|mrn|uhid|address|mobile|phone|email|ref(?:erence)?(?:\s+no)?|doctor|physician)(?![a-zA-Z]))([A-Z][a-zA-Z.'\-]+(?:[ \t]+[A-Z][a-zA-Z.'\-]+){0,3})/i,
];

/** Best-effort patient name printed on the document (first match). */
export function extractPrintedPatientName(text: string): string | null {
  const slice = text.slice(0, 20000);
  for (const pattern of NAME_PATTERNS) {
    const match = slice.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

const HONORIFICS = new Set(["dr", "mr", "mrs", "ms", "miss", "shri", "kumari"]);
function nameTokens(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((t) => t.length >= 2 && !HONORIFICS.has(t)),
  );
}

/**
 * True when both names are known and share no token of length >= 2 (honorifics excluded)
 * (initials/nicknames make this conservative: only flag when there is
 * no plausible overlap at all).
 */
export function patientNameMismatch(
  printedName: string | null,
  profileName: string | null | undefined,
): boolean {
  if (!printedName || !profileName) return false;
  const printed = nameTokens(printedName);
  const profile = nameTokens(profileName);
  if (!printed.size || !profile.size) return false;
  return ![...printed].some((t) => profile.has(t));
}

const PREGNANCY_TERMS = [
  /\bpregnan(?:t|cy|cies)\b/i,
  /\bgestational\b/i,
  /गर्भवती|गर्भावस्था/,
  /\bpregnant\b/i,
];

/**
 * Sensitivity flags that change how printed reference ranges should be
 * read. Flagging only: ranges still come strictly from the document.
 */
export function sensitivityFlagsFromText(
  text: string,
  patientAges: Array<number | null | undefined>,
): string[] {
  const flags: string[] = [];
  // Strip negated clauses first so a positive elsewhere still flags
  // ("not pregnant; wife is pregnant" -> flag) while pure negations
  // ("pregnancy test negative", "Pregnancy: No") do not.
  const cleaned = text.replace(
    /\b(?:not pregnant|no pregnancy|pregnancy test negative|non-?pregnant|pregnancy ruled out|pregnancy\s*:\s*(?:no|negative)|pregnancy\s+(?:test\s+)?negative|hcg[^.;\n]{0,20}negative)\b/gi,
    " ",
  );
  if (PREGNANCY_TERMS.some((p) => p.test(cleaned))) flags.push("pregnancy_mentioned");
  // Single age (minimum wins): per-lab patientAge repeats the same
  // patient; inconsistent extractions must not raise both flags, and
  // order must not matter ([71, 7] and [7, 71] both -> pediatric).
  const ages = patientAges.filter((a): a is number => typeof a === "number" && Number.isFinite(a));
  const age = ages.length ? Math.min(...ages) : undefined;
  if (typeof age === "number" && age >= 0 && age < 18) flags.push("pediatric_patient");
  else if (typeof age === "number" && age >= 65) flags.push("elderly_patient");
  return flags;
}

/**
 * Same-report unit conflicts: rows sharing a canonical analyte whose
 * printed units differ (e.g. glucose in mg/dL on one row, mmol/L on
 * another). Returns index-aligned flags; display-only, values are
 * still normalized by the curated table as before.
 */
export function detectUnitConflicts(
  rows: Array<{ canonicalName: string; unit?: string | null }>,
): boolean[] {
  const unitsByName = new Map<string, Set<string>>();
  for (const row of rows) {
    const unit = (row.unit ?? "").trim().toLowerCase();
    if (!unit) continue;
    const set = unitsByName.get(row.canonicalName) ?? new Set<string>();
    set.add(unit);
    unitsByName.set(row.canonicalName, set);
  }
  const conflicted = new Set(
    [...unitsByName].filter(([, units]) => units.size > 1).map(([name]) => name),
  );
  return rows.map((row) => conflicted.has(row.canonicalName));
}
