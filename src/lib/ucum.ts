// P4 T4.4 — UCUM unit mapping and conversion.
//
// Printed lab units are free text ("mg/dl", "lakhs/cumm", "µIU/mL"); UCUM
// (unitsofmeasure.org) is the machine-readable vocabulary the rest of the
// system speaks. This module is the only bridge between the two, and it is
// deliberately narrow:
//   - a printed unit is converted only when it is in the map below (or is
//     already a valid UCUM code verbatim), so an unknown spelling fails closed
//     to `null` instead of being guessed at;
//   - the NLM's own @lhncbc/ucum-lhc library validates and converts, so the
//     arithmetic is not re-implemented here;
//   - mass<->molar conversions need a molecular weight, which comes only from
//     the curated analyte table, never from this module.
import * as ucumModule from "@lhncbc/ucum-lhc";

// The package is CommonJS with no type declarations. Node exposes its exports
// as a namespace, while some bundlers wrap them under `default`; accept both
// shapes, and fail closed (no conversion) if neither is present.
const ucumNamespace = ucumModule as unknown as {
  UcumLhcUtils?: typeof import("@lhncbc/ucum-lhc").UcumLhcUtils;
  default?: typeof import("@lhncbc/ucum-lhc");
};
const UcumLhcUtils = ucumNamespace.UcumLhcUtils ?? ucumNamespace.default?.UcumLhcUtils;
const utils = UcumLhcUtils ? UcumLhcUtils.getInstance() : null;

/**
 * Printed spelling (normalized: lowercase, µ→u, ³→^3, no parentheses/spaces)
 * to UCUM code. Every value is validated by the library in the tests.
 */
export const PRINTED_UNIT_TO_UCUM: Readonly<Record<string, string>> = Object.freeze({
  // mass concentration
  "mg/dl": "mg/dL",
  "mg%": "mg/dL",
  "mg/100ml": "mg/dL",
  "mg/l": "mg/L",
  "mg/ml": "mg/mL",
  "g/l": "g/L",
  "gm/l": "g/L",
  "g/dl": "g/dL",
  "gm/dl": "g/dL",
  "gm%": "g/dL",
  "g/100ml": "g/dL",
  "ng/ml": "ng/mL",
  "ng/dl": "ng/dL",
  "pg/ml": "pg/mL",
  "pg/dl": "pg/dL",
  "ug/ml": "ug/mL",
  "ug/dl": "ug/dL",
  "ug/l": "ug/L",
  // substance concentration
  "mmol/l": "mmol/L",
  "umol/l": "umol/L",
  "nmol/l": "nmol/L",
  "pmol/l": "pmol/L",
  "meq/l": "meq/L",
  "mol/l": "mol/L",
  // enzyme activity and hormones
  "u/l": "U/L",
  "iu/l": "[IU]/L",
  "miu/l": "m[IU]/L",
  "uiu/ml": "u[IU]/mL",
  "miu/ml": "m[IU]/mL",
  "uiu/l": "u[IU]/L",
  // cell counts
  "10^3/ul": "10*3/uL",
  "x10^3/ul": "10*3/uL",
  "10^3/mcl": "10*3/uL",
  "k/ul": "10*3/uL",
  "thou/ul": "10*3/uL",
  "10^3/cumm": "10*3/uL",
  "10^6/ul": "10*6/uL",
  "million/ul": "10*6/uL",
  "mill/cumm": "10*6/uL",
  "lakh/cmm": "10*5/uL",
  "lakhs/cumm": "10*5/uL",
  "lac/cumm": "10*5/uL",
  "10^9/l": "10*9/L",
  "x10^9/l": "10*9/L",
  "cells/cumm": "/uL",
  "/cumm": "/uL",
  cumm: "/uL",
  "cells/l": "/L",
  // proportion and ratios
  "%": "%",
  percent: "%",
  ratio: "1",
  index: "1",
  // time and rate
  sec: "s",
  seconds: "s",
  min: "min",
  mins: "min",
  hr: "h",
  hrs: "h",
  hour: "h",
  hours: "h",
  "mm/hr": "mm/h",
  // other common printouts
  fl: "fL",
  pg: "pg",
  "ml/min": "mL/min",
  "ml/min/1.73m2": "mL/min/{1.73_m2}",
  "ml/min/1.73": "mL/min/{1.73_m2}",
  "mg/g": "mg/g",
  "mg/24h": "mg/(24.h)",
  "mg/24hr": "mg/(24.h)",
  "ug/24h": "ug/(24.h)",
});

/** The normalization used for map keys. */
export function printedUnitKey(unit: string | null | undefined): string {
  return (unit ?? "")
    .trim()
    .toLowerCase()
    .replace(/[μµ]/g, "u")
    .replace(/³/g, "^3")
    .replace(/[()]/g, "")
    .replace(/\s+/g, "");
}

const validity = new Map<string, boolean>();

/** Whether the library accepts `code` verbatim as UCUM (case matters). */
export function isValidUcumUnit(code: string | null | undefined): boolean {
  const trimmed = (code ?? "").trim();
  if (!trimmed) return false;
  const cached = validity.get(trimmed);
  if (cached !== undefined) return cached;
  let valid = false;
  if (!utils) return false;
  try {
    valid = utils.validateUnitString(trimmed, false).status === "valid";
  } catch {
    valid = false;
  }
  validity.set(trimmed, valid);
  return valid;
}

const resolved = new Map<string, string | null>();

/**
 * A printed unit as UCUM, or null when it cannot be read.
 *
 * Already-UCUM codes pass through verbatim, but only when the library accepts
 * them exactly: "mg/dl" is not UCUM, "mg/dL" is.
 */
export function toUcumUnit(printed: string | null | undefined): string | null {
  const key = printedUnitKey(printed);
  if (!key) return null;
  const cached = resolved.get(key);
  if (cached !== undefined) return cached;
  const mapped = PRINTED_UNIT_TO_UCUM[key] ?? (printed ?? "").trim();
  const code = isValidUcumUnit(mapped) ? mapped : null;
  resolved.set(key, code);
  return code;
}

export type UcumConversionOptions = {
  /** Molar mass in g/mol; only ever supplied from the curated table. */
  molecularWeight?: number;
};

/**
 * Convert `value` between two printed units, or null when either unit is
 * unreadable or the dimensions do not convert. Never guesses.
 */
export function convertUcum(
  value: number,
  from: string | null | undefined,
  to: string | null | undefined,
  options: UcumConversionOptions = {},
): number | null {
  if (!Number.isFinite(value)) return null;
  const fromCode = toUcumUnit(from);
  const toCode = toUcumUnit(to);
  if (!fromCode || !toCode || !utils) return null;
  try {
    const result = utils.convertUnitTo(fromCode, value, toCode, {
      molecularWeight: options.molecularWeight ?? null,
    });
    if (result.status !== "succeeded" || !Number.isFinite(result.toVal)) return null;
    return result.toVal as number;
  } catch {
    return null;
  }
}

/** The factor `from` -> `to`, or null when the pair does not convert. */
export function ucumConversionFactor(
  from: string | null | undefined,
  to: string | null | undefined,
  options: UcumConversionOptions = {},
): number | null {
  return convertUcum(1, from, to, options);
}
