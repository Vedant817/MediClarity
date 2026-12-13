// Goal 5/7 upload trust signals: deterministic, text-only checks over
// extracted report text. No diagnosis, no inference beyond presence.

const NAME_PATTERNS = [
  /\bpatient(?:\s+name)?\s*[:\-][ \t]*([A-Z][a-zA-Z.'\-]+(?:[ \t]+[A-Z][a-zA-Z.'\-]+){0,3})/i,
  /\bname\s*[:\-][ \t]*([A-Z][a-zA-Z.'\-]+(?:[ \t]+[A-Z][a-zA-Z.'\-]+){0,3})/i,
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

function nameTokens(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((t) => t.length >= 3),
  );
}

/**
 * True when both names are known and share no token of length >= 3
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
  if (PREGNANCY_TERMS.some((p) => p.test(text))) flags.push("pregnancy_mentioned");
  if (patientAges.some((a) => typeof a === "number" && a >= 0 && a < 18)) {
    flags.push("pediatric_patient");
  }
  if (patientAges.some((a) => typeof a === "number" && a >= 65)) {
    flags.push("elderly_patient");
  }
  return flags;
}
