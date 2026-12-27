// P10 (T10.3): numeric, unit, range, date, and code preservation guard for translation.
// Replaces clinical tokens with immutable placeholders before translation, then
// restores and verifies exact survival so a translator cannot alter a value or range.
import { ensureDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

export interface MaskedToken {
  readonly placeholder: string;
  readonly original: string;
}

export interface MaskedTranslationPayload {
  readonly maskedText: string;
  readonly tokens: readonly MaskedToken[];
}

export class TranslationIntegrityError extends Error {
  readonly missing: readonly string[];
  readonly unexpected: readonly string[];
  constructor(missing: readonly string[], unexpected: readonly string[]) {
    super("Translation failed clinical token integrity verification");
    this.name = "TranslationIntegrityError";
    this.missing = missing;
    this.unexpected = unexpected;
  }
}

// Match ISO dates, LOINC/local codes, ranges ("12.0 - 15.5 g/dL"), comparators (<=, >=, <, >, ≤, ≥),
// and value+unit (including %) or plain decimals without \b stripping non-word characters.
const PROTECTED_TOKEN_RE =
  /(?<![A-Za-z0-9_])(?:\d{4}-\d{2}-\d{2}|\d{1,5}-\d|MC-[A-Z0-9-]+|[<>≤≥]=?\s*\d+(?:[.,]\d+)?\s*(?:-|–|to)\s*\d+(?:[.,]\d+)?(?:\s*(?:g\/dL|mg\/dL|mmol\/L|µmol\/L|umol\/L|mEq\/L|U\/L|IU\/L|mIU\/L|ng\/mL|pg\/mL|%|10\^[369]\/(?:uL|µL|L)))?|\d+(?:[.,]\d+)?\s*(?:-|–|to)\s*\d+(?:[.,]\d+)?(?:\s*(?:g\/dL|mg\/dL|mmol\/L|µmol\/L|umol\/L|mEq\/L|U\/L|IU\/L|mIU\/L|ng\/mL|pg\/mL|%|10\^[369]\/(?:uL|µL|L)))?|[<>≤≥]=?\s*\d+(?:[.,]\d+)?(?:\s*(?:g\/dL|mg\/dL|mmol\/L|µmol\/L|umol\/L|mEq\/L|U\/L|IU\/L|mIU\/L|ng\/mL|pg\/mL|%|10\^[369]\/(?:uL|µL|L)))?|\d+(?:[.,]\d+)?(?:\s*(?:g\/dL|mg\/dL|mmol\/L|µmol\/L|umol\/L|mEq\/L|U\/L|IU\/L|mIU\/L|ng\/mL|pg\/mL|%|10\^[369]\/(?:uL|µL|L)))?)(?![A-Za-z0-9_])/g;

export function maskClinicalTokens(
  text: string,
  options: { enabled?: boolean } = {},
): MaskedTranslationPayload {
  assertExpansionEnabled("translation", options.enabled ?? false);
  const tokens: MaskedToken[] = [];
  const maskedText = text.replace(PROTECTED_TOKEN_RE, (match) => {
    const placeholder = `[[MC_T${tokens.length}]]`;
    tokens.push({ placeholder, original: match });
    return placeholder;
  });
  return { maskedText, tokens };
}

export function restoreAndVerifyClinicalTokens(
  translatedText: string,
  tokens: readonly MaskedToken[],
  options: { enabled?: boolean } = {},
): string {
  assertExpansionEnabled("translation", options.enabled ?? false);
  const missing: string[] = [];
  const unexpected: string[] = [];
  const expectedSet = new Set(tokens.map((t) => t.placeholder));

  for (const found of translatedText.matchAll(/\[\[MC_T\d+\]\]/g)) {
    if (!expectedSet.has(found[0])) unexpected.push(found[0]);
  }

  let restored = translatedText;
  for (const token of tokens) {
    const occurrences = restored.split(token.placeholder).length - 1;
    if (occurrences !== 1) {
      missing.push(token.placeholder);
      continue;
    }
    restored = restored.replace(token.placeholder, token.original);
  }
  if (missing.length > 0 || unexpected.length > 0) {
    throw new TranslationIntegrityError(missing, unexpected);
  }
  return ensureDisclaimer(restored, "api");
}
