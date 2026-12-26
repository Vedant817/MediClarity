// P4 T4.5 — reference-range provenance and multi-band semantics.
//
// The only source of a range is the document. This module turns the printed
// range text into structured bounds without ever inventing one:
//   - a two-sided interval ("70-99", "70 – 99", "70 to 99 mg/dL")
//   - one-sided bounds ("<200", "<=200", "up to 200", ">40", "at least 40")
//   - multi-band cells ("Desirable: <200; Borderline: 200-239; High: >=240")
//   - qualitative results ("Negative", "Non-reactive", "Trace")
//   - anything ambiguous (a bare number, two ranges with no labels) is EMPTY,
//     not a guess: the flag then stays unknown and the printed text is kept.
//
// `refText` is always preserved verbatim, so a surface can show exactly what the
// document said even when the structure is empty or only partly understood.

export type RangeBand = {
  /** The label the document printed, e.g. "Desirable", "Male", "Adult". */
  label: string;
  /** The band's own text, e.g. "<200". */
  text: string;
  min?: number;
  max?: number;
};

export type ParsedRange = {
  kind: "interval" | "below" | "above" | "bands" | "qualitative" | "empty";
  min?: number;
  max?: number;
  bands?: RangeBand[];
  qualitative?: string;
  /** Exactly what the document printed, trimmed. */
  refText: string;
};

const NUM = String.raw`([0-9]+(?:\.[0-9]+)?)`;

function normalize(text: string): string {
  return text
    .replace(/[‐-―−]/g, "-")
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/\s+/g, " ")
    .trim();
}

function intervalMatches(text: string): RegExpMatchArray[] {
  return [...text.matchAll(new RegExp(`${NUM}\\s*(?:-|to)\\s*${NUM}`, "gi"))];
}

function maxMatches(text: string): RegExpMatchArray[] {
  return [
    ...text.matchAll(new RegExp(`(?:<=?|<)\\s*${NUM}`, "gi")),
    ...text.matchAll(new RegExp(`(?:up ?to|max(?:imum)?(?: of)?)\\s*${NUM}`, "gi")),
  ];
}

function minMatches(text: string): RegExpMatchArray[] {
  return [
    ...text.matchAll(new RegExp(`(?:>=?|>)\\s*${NUM}`, "gi")),
    ...text.matchAll(new RegExp(`(?:at least|not less than|min(?:imum)?(?: of)?)\\s*${NUM}`, "gi")),
  ];
}

function countBoundExpressions(text: string): number {
  return intervalMatches(text).length + maxMatches(text).length + minMatches(text).length;
}

const QUALITATIVE =
  /\b(negative|non[- ]?reactive|reactive|positive|trace|nil|absent|present|normal|not detected|detected)\b/i;

function parseBands(text: string): RangeBand[] | null {
  // A band cell is a list of "Label: bounds" segments. Split on the separators
  // documents actually use, then keep only segments that carry a label AND
  // parseable bounds; two or more make it a multi-band cell.
  const segments = text
    .split(/[;\n]|,(?=\s*[A-Za-z0-9<>])/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const bands: RangeBand[] = [];
  for (const segment of segments) {
    const colon = segment.indexOf(":");
    if (colon <= 0) continue;
    const label = segment.slice(0, colon).trim();
    const body = segment.slice(colon + 1).trim();
    if (!label || label.length > 40 || !/[A-Za-z]/.test(label) || !body) continue;
    const bounds = parseSingleBounds(body);
    if (!bounds) continue;
    bands.push({ label, text: body, ...bounds });
  }
  return bands.length >= 2 ? bands : null;
}

function parseSingleBounds(text: string): { min?: number; max?: number } | null {
  const normalized = normalize(text);
  const interval = intervalMatches(normalized)[0];
  if (interval) {
    const min = Number(interval[1]);
    const max = Number(interval[2]);
    // An inverted interval (e.g. OCR typo "6-0") is ambiguous: refuse rather than guess/flag.
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return null;
    return { min, max };
  }
  const max = maxMatches(normalized)[0];
  if (max) return { max: Number(max[1]) };
  const min = minMatches(normalized)[0];
  if (min) return { min: Number(min[1]) };
  return null;
}

/** Parse one printed reference-range cell. Never invents a bound. */
export function parsePrintedRange(raw: string | null | undefined): ParsedRange {
  const refText = (raw ?? "").trim();
  if (!refText) return { kind: "empty", refText };
  const text = normalize(refText);

  const bands = parseBands(refText);
  if (bands) return { kind: "bands", bands, refText };

  // More than one bound expression with no labels is ambiguous: refusing is
  // safer than silently taking the first one.
  if (countBoundExpressions(text) > 1) return { kind: "empty", refText };

  const bounds = parseSingleBounds(text);
  if (bounds) {
    if (bounds.min !== undefined && bounds.max !== undefined) {
      return { kind: "interval", ...bounds, refText };
    }
    if (bounds.max !== undefined) return { kind: "below", ...bounds, refText };
    return { kind: "above", ...bounds, refText };
  }

  const qualitative = QUALITATIVE.exec(text)?.[1]?.toLowerCase();
  if (qualitative) {
    return {
      kind: "qualitative",
      qualitative: qualitative.replace(/^non\s+reactive$/, "non-reactive"),
      refText,
    };
  }

  return { kind: "empty", refText };
}

export type PatientContext = { age?: number | null; sex?: string | null };

function ageRule(label: string): { min: number; max: number } | null {
  const text = label.toLowerCase();
  if (/\b(adult|adults)\b/.test(text)) return { min: 18, max: 120 };
  if (/\b(child|children|pediatric|paediatric)\b/.test(text)) return { min: 0, max: 17 };
  if (/\b(infant|infants)\b/.test(text)) return { min: 0, max: 2 };
  if (/\b(neonat|newborn)\b/.test(text)) return { min: 0, max: 1 };
  const range = /(\d{1,3})\s*-\s*(\d{1,3})\s*(?:y|yr|yrs|year|years)?/.exec(text);
  if (range) return { min: Number(range[1]), max: Number(range[2]) };
  const above = /(?:>=|>|over|above)\s*(\d{1,3})/.exec(text);
  if (above) return { min: Number(above[1]), max: 120 };
  const below = /(?:<=|<|under|below)\s*(\d{1,3})/.exec(text);
  if (below) return { min: 0, max: Number(below[1]) };
  return null;
}

function sexRule(label: string): "male" | "female" | null {
  const text = label.toLowerCase();
  if (/\b(male|males|men|man|boys?)\b/.test(text)) return "male";
  if (/\b(female|females|women|woman|girls?)\b/.test(text)) return "female";
  return null;
}

/**
 * Pick exactly one band, and only when the document printed the patient's age
 * or sex so the choice is not a guess. Returns null when several bands remain
 * possible (the caller then keeps the flag unknown and shows every band).
 */
export function selectBand(bands: RangeBand[], patient: PatientContext = {}): RangeBand | null {
  const sex = patient.sex?.toLowerCase() ?? null;
  const age = typeof patient.age === "number" ? patient.age : null;
  const candidates = bands.filter((band) => {
    const wantedSex = sexRule(band.label);
    if (wantedSex) {
      if (sex === null || sex !== wantedSex) return false;
    }
    const wantedAge = ageRule(band.label);
    if (wantedAge) {
      if (age === null || age < wantedAge.min || age > wantedAge.max) return false;
    }
    return true;
  });
  return candidates.length === 1 ? candidates[0] : null;
}
