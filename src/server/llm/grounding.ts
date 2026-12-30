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
  const normalized = normalizeOcrTextForGrounding(ocrText);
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

/**
 * Ground extracted lab values and reference bounds against the source OCR text.
 *
 * - Verifies `value`, `refMin`, and `refMax` appear in normalized OCR text.
 * - If `refMin` or `refMax` is not grounded in OCR text, drops `refMin`/`refMax`
 *   (and `refText` to prevent downstream re-parsing of invented ranges), sets
 *   `groundingFailed: true`, `referenceRangeSource: "missing"`, and `flag: "unknown"`.
 * - If `value` is not grounded in OCR text, sets `valueGrounded: false` and
 *   `groundingFailed: true` while preserving the extracted row for auditability.
 */
export function groundExtractedLabsToOcr(labs: ExtractedLab[], ocrText: string): GroundedLab[] {
  const groundedSet = new Set(extractGroundedNumbers(ocrText));

  return labs.map((lab) => {
    const failures: GroundingFailureField[] = [];
    const valueGrounded = hasGroundedNumber(lab.value, groundedSet);
    if (!valueGrounded) {
      failures.push("value");
    }

    const refMinGrounded = lab.refMin != null ? hasGroundedNumber(lab.refMin, groundedSet) : null;
    const refMaxGrounded = lab.refMax != null ? hasGroundedNumber(lab.refMax, groundedSet) : null;

    if (refMinGrounded === false) failures.push("refMin");
    if (refMaxGrounded === false) failures.push("refMax");

    const rangeFailed = refMinGrounded === false || refMaxGrounded === false;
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
        groundingFailed: failures.length > 0,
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
