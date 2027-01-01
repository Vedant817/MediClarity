// P3 T3.3 — Structured output JSON Schema generation & deterministic OCR grounding.
//
// Mechanically enforces Non-Negotiable N2 ("No invented reference ranges"):
// every extracted numeric `value`, `refMin`, and `refMax` is checked against the
// normalized OCR text (including Devanagari digits ०-९ -> 0-9, Indian/US
// thousands commas, decimal commas, and OCR spacing). If `refMin` or `refMax`
// is absent from the OCR text, both bounds are dropped (`undefined`),
// `groundingFailed` is set to `true`, `referenceRangeSource` is `"missing"`,
// and `flag` becomes `"unknown"`.
import { z } from "zod";
import type { ExtractedLab } from "../../lib/labs.ts";
import { parsePrintedRange } from "../../lib/range-parse.ts";

export type GroundingFailureField = "value" | "refMin" | "refMax";

export type GroundedLab = Omit<ExtractedLab, "refMin" | "refMax" | "refText" | "flag"> & {
  refMin?: number;
  refMax?: number;
  refText?: string;
  flag?: "normal" | "high" | "low" | "unknown";
  valueGrounded: boolean;
  refMinGrounded: boolean | null;
  refMaxGrounded: boolean | null;
  groundingFailed: boolean;
  groundingFailures: GroundingFailureField[];
  referenceRangeSource: "lab_provided" | "missing";
};

const DEVANAGARI_ZERO = 0x0966;

/**
 * Normalize Devanagari digits (०-९ -> 0-9), Unicode dashes, and OCR spacing
 * around decimal separators/commas so printed numeric values match reliably.
 */
export function normalizeOcrTextForGrounding(ocrText: string): string {
  let out = "";
  for (const ch of String(ocrText ?? "")) {
    const code = ch.charCodeAt(0);
    if (code >= DEVANAGARI_ZERO && code <= DEVANAGARI_ZERO + 9) {
      out += String(code - DEVANAGARI_ZERO);
    } else {
      out += ch;
    }
  }
  return out
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, " ")
    .replace(/(\d)[ \t]*\.[ \t]*(\d)/g, "$1.$2")
    .replace(/(\d)[ \t]*,[ \t]*(\d)/g, "$1,$2");
}

// Ordered from most-specific grouped thousands (US & Indian lakhs/crores) to
// decimal commas (1-2 decimal digits), leading-dot decimals, and plain numbers.
const NUMBER_TOKEN_RE =
  /(?:^|[^\w.])(-)?(?=((?:\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)(?:\.\d+)?|\.\d+|\d+,\d{1,2}(?!\d)))((?:\d{1,3}(?:,\d{2,3})*,\d{3})(?:\.\d+)?|\d+,\d{1,2}(?!\d)|\d+(?:\.\d+)?|\.\d+)/g;

function parseNumericToken(token: string, negative: boolean): number | null {
  let canonical = token;
  if (/^\d+,\d{1,2}$/.test(canonical)) {
    canonical = canonical.replace(",", ".");
  } else {
    canonical = canonical.replace(/,/g, "");
  }
  const parsed = Number(negative ? `-${canonical}` : canonical);
  if (!Number.isFinite(parsed)) return null;
  return Object.is(parsed, -0) ? 0 : parsed;
}

/**
 * Extract all numeric literals present in normalized OCR text.
 * Preserves negative signs only when `-` is directly attached to the number
 * and not acting as a range separator after another digit/word (e.g. `10-15`).
 */
export function extractGroundedNumbers(ocrText: string): number[] {
  return extractGroundedNumbersFromNormalized(normalizeOcrTextForGrounding(ocrText));
}

function extractGroundedNumbersFromNormalized(normalized: string): number[] {
  const found = new Set<number>();

  NUMBER_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMBER_TOKEN_RE.exec(normalized)) !== null) {
    const negSign = match[1];
    const token = match[3];
    if (!token) continue;

    // If preceded by a digit (e.g. `10-15`), `-` is a range dash, not negation.
    const matchStart = match.index;
    const prefixChar =
      matchStart > 0 || match[0].length > token.length + (negSign ? 1 : 0)
        ? normalized[matchStart]
        : "";
    const isRangeDash = Boolean(negSign && /\d/.test(prefixChar));
    const parsed = parseNumericToken(token, Boolean(negSign) && !isRangeDash);
    if (parsed !== null) {
      found.add(parsed);
    }
    // Step back by 1 if the trailing character wasn't consumed? No, lookahead didn't consume trailing.
    // However, the leading non-\w. delimiter WAS consumed, so advance lastIndex carefully if needed;
    // since numbers cannot start with a non-digit/non-dot, adjacent numbers separated by `-` (10-15)
    // need the `-` to be visible to the next match! Backtrack 1 char if the match ended right before `-`?
    // Wait: in `10-15`, match 1 ends at `0` (index 2). Next char is `-` (index 2), so match 2 starts at `-`!
  }

  return [...found];
}

function hasGroundedNumber(target: number, grounded: ReadonlySet<number>): boolean {
  if (!Number.isFinite(target)) return false;
  const normalized = Object.is(target, -0) ? 0 : target;
  if (grounded.has(normalized)) return true;
  for (const candidate of grounded) {
    if (Math.abs(candidate - normalized) <= 1e-9) return true;
  }
  return false;
}

function normalizeLineForRangeCheck(text: string): string {
  return normalizeOcrTextForGrounding(text).toLowerCase().replace(/\s+/g, " ").trim();
}

type GroundingContext = {
  lines: string[];
  lowerLines: string[];
  normalizedForRangeCheck: string;
  globalGroundedSet: ReadonlySet<number>;
};

function buildGroundingContext(ocrText: string): GroundingContext {
  const normalizedText = normalizeOcrTextForGrounding(ocrText);
  const lines = normalizedText.split(/\r?\n/);
  return {
    lines,
    lowerLines: lines.map((line) => line.toLowerCase()),
    normalizedForRangeCheck: normalizedText.toLowerCase().replace(/\s+/g, " ").trim(),
    globalGroundedSet: new Set(extractGroundedNumbersFromNormalized(normalizedText)),
  };
}

function refTextGroundedInOcr(refText: string | null | undefined, ctx: GroundingContext): boolean {
  if (!refText || !refText.trim()) return true;
  const trimmed = refText.trim();
  const normOcr = ctx.normalizedForRangeCheck;
  const normRef = normalizeLineForRangeCheck(trimmed);
  // Check direct normalized substring (covers qualitative ranges like "Negative" or "12.0 - 15.5").
  if (normRef.length > 0 && normOcr.includes(normRef)) return true;
  // Otherwise require every numeric bound parsed from refText to appear in OCR text.
  const parsed = parsePrintedRange(trimmed);
  const bounds: number[] = [];
  if (parsed.min !== undefined) bounds.push(parsed.min);
  if (parsed.max !== undefined) bounds.push(parsed.max);
  if (bounds.length === 0) return false;
  return bounds.every((b) => hasGroundedNumber(b, ctx.globalGroundedSet));
}

/**
 * Numbers printed on the very lines that name this test. The value must
 * come from its own row: a sibling row's number elsewhere in the
 * document is not evidence for this row (R01 — B's 172 grounded A).
 * Returns null when the printed name appears on no line (OCR-garbled
 * name or value wrapped onto the next line), letting the caller fall
 * back to the wider line-window check used for ranges.
 */
function localValueNumbersForLab(
  lab: ExtractedLab,
  ctx: GroundingContext,
): ReadonlySet<number> | null {
  const needle = normalizeOcrTextForGrounding(lab.test ?? "")
    .toLowerCase()
    .trim();
  if (!needle) return null;
  const matched = ctx.lines.filter((_, i) => ctx.lowerLines[i].includes(needle));
  if (matched.length === 0) return null;
  const numbers = new Set(extractGroundedNumbersFromNormalized(matched.join("\n")));
  return numbers.size > 0 ? numbers : null;
}

function localGroundedNumbersForLab(lab: ExtractedLab, ctx: GroundingContext): ReadonlySet<number> {
  const lines = ctx.lines;
  // Fallbacks return a copy: the context set is shared across labs
  // and must never be mutated through a returned reference.
  if (lines.length <= 2) return new Set(ctx.globalGroundedSet);
  const needle = normalizeOcrTextForGrounding(lab.test ?? "")
    .toLowerCase()
    .trim();
  if (!needle) return new Set(ctx.globalGroundedSet);
  const matched: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (ctx.lowerLines[i].includes(needle)) {
      for (let j = Math.max(0, i - 1); j <= Math.min(lines.length - 1, i + 1); j += 1) {
        matched.push(lines[j]);
      }
    }
  }
  if (matched.length === 0) return new Set(ctx.globalGroundedSet);
  return new Set(extractGroundedNumbersFromNormalized(matched.join("\n")));
}

/**
 * Ground extracted lab values and reference bounds against the source OCR text.
 *
 * - Verifies `value`, `refMin`, `refMax`, and `refText` appear in normalized OCR text
 *   (line-windowed around the printed test name for multi-line reports).
 * - If `refMin`, `refMax`, or `refText` is not grounded in OCR text, drops
 *   `refMin`/`refMax`/`refText`, sets `groundingFailed: true`,
 *   `referenceRangeSource: "missing"`, and `flag: "unknown"`.
 * - If `value` is not grounded in OCR text, sets `valueGrounded: false` and
 *   `groundingFailed: true` while preserving the extracted row for auditability.
 */
export function groundExtractedLabsToOcr(labs: ExtractedLab[], ocrText: string): GroundedLab[] {
  const ctx = buildGroundingContext(ocrText);

  return labs.map((lab) => {
    const failures: GroundingFailureField[] = [];
    // R01: ground the value against its own row's numbers when the
    // printed name is locatable; only fall back to the document-wide
    // set when the name itself cannot be found in the text.
    const localValueSet = localValueNumbersForLab(lab, ctx);
    const valueGrounded = localValueSet
      ? hasGroundedNumber(lab.value, localValueSet)
      : hasGroundedNumber(lab.value, ctx.globalGroundedSet);
    if (!valueGrounded) {
      failures.push("value");
    }

    const rangeGroundedSet = localGroundedNumbersForLab(lab, ctx);
    const refMinGrounded =
      lab.refMin != null ? hasGroundedNumber(lab.refMin, rangeGroundedSet) : null;
    const refMaxGrounded =
      lab.refMax != null ? hasGroundedNumber(lab.refMax, rangeGroundedSet) : null;

    if (refMinGrounded === false) failures.push("refMin");
    if (refMaxGrounded === false) failures.push("refMax");

    const refTextOk = refTextGroundedInOcr(lab.refText, ctx);
    const rangeFailed = refMinGrounded === false || refMaxGrounded === false || !refTextOk;
    const hasRange = lab.refMin != null || lab.refMax != null;

    if (rangeFailed || !hasRange) {
      return {
        ...lab,
        refMin: undefined,
        refMax: undefined,
        refText: rangeFailed ? undefined : (lab.refText ?? undefined),
        flag: "unknown",
        valueGrounded,
        refMinGrounded,
        refMaxGrounded,
        groundingFailed: failures.length > 0 || !refTextOk,
        groundingFailures: failures,
        referenceRangeSource: "missing",
      };
    }

    return {
      ...lab,
      refMin: lab.refMin ?? undefined,
      refMax: lab.refMax ?? undefined,
      refText: lab.refText ?? undefined,
      flag: lab.flag ?? undefined,
      valueGrounded,
      refMinGrounded,
      refMaxGrounded,
      groundingFailed: failures.length > 0,
      groundingFailures: failures,
      referenceRangeSource: "lab_provided",
    };
  });
}

/**
 * Convert a Zod 4 schema into a JSON Schema object suitable for OpenAI-compatible
 * guided decoding (`response_format: { type: "json_schema" }`).
 * Uses `unrepresentable: "any"` + `io: "input"` so schemas containing input
 * normalization `.transform(...)` steps (such as `extractedLabsSchema`) convert cleanly.
 */
export function buildJsonSchema<T extends z.ZodType>(zodSchema: T): Record<string, unknown> {
  return z.toJSONSchema(zodSchema, {
    unrepresentable: "any",
    io: "input",
  }) as Record<string, unknown>;
}
