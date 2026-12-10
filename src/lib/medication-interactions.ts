// P6: pairwise medication interaction matching, pure.
//
// The route fetches FDA label text per medication; deciding whether a label
// mentions another medication is pure logic and lives here. Matching is
// whole-word on normalized names: a recorded name may carry a dose or salt
// ("Metformin 500mg", "Atorvastatin calcium"), and a short name must not match
// inside an unrelated word ("Iron" in "environmental").
//
// This is label-text matching, not a complete interaction check.

export type MedicationEntry = { id?: string; name: string };

export type InteractionSignal = {
  medicines: [string, string];
  source: "FDA product label";
  message: string;
};

// Salt and form suffixes: the active moiety is the name before them
// ("Atorvastatin calcium" is atorvastatin, "Metformin hydrochloride" is
// metformin). Not a complete pharmacopoeia, just the common ones.
const SALT_SUFFIXES = new Set([
  "calcium",
  "sodium",
  "potassium",
  "magnesium",
  "hydrochloride",
  "hcl",
  "sulfate",
  "sulphate",
  "maleate",
  "tartrate",
  "fumarate",
  "succinate",
  "acetate",
  "phosphate",
  "citrate",
  "chloride",
  "mesylate",
  "besylate",
  "oxalate",
  "lactate",
  "bitartrate",
  "dihydrate",
  "monohydrate",
]);

/** Lowercase, drop a dose or parenthetical, a salt suffix, and punctuation. */
export function normalizeDrugName(name: string): string {
  const words = String(name ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|units?)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  while (words.length > 1 && SALT_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

function wholeWordIncludes(text: string, name: string): boolean {
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(text);
}

/**
 * Signals from labels keyed by medication id (or name). A pair is reported
 * once, and a medication never interacts with itself.
 */
export function matchLabelSignals(
  medications: MedicationEntry[],
  labels: Map<string, string>,
): InteractionSignal[] {
  const seen = new Set<string>();
  const signals: InteractionSignal[] = [];
  for (const medication of medications) {
    const labelKey = medication.id ?? medication.name;
    const text = normalizeDrugName(labels.get(labelKey) ?? "");
    if (!text) continue;
    for (const other of medications) {
      if (other === medication) continue;
      if ((other.id ?? other.name) === labelKey) continue;
      const name = normalizeDrugName(other.name);
      if (!wholeWordIncludes(text, name)) continue;
      const pair = [medication.name, other.name].sort().join("|");
      if (seen.has(pair)) continue;
      seen.add(pair);
      signals.push({
        medicines: [medication.name, other.name],
        source: "FDA product label",
        message: `The ${medication.name} label mentions ${other.name}. Ask a pharmacist or clinician to review this combination.`,
      });
    }
  }
  return signals;
}
