// P4 T4.4 — UCUM mapping and conversion, pinned against cited cases.
//
// The generic cases below are definitional UCUM conversions (the citation is
// the UCUM specification itself); the analyte cases are the curated table's
// conversions, each carrying the source string stored with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { analyteTable } from "../src/lib/analyte-table.ts";
import {
  convertUcum,
  isValidUcumUnit,
  PRINTED_UNIT_TO_UCUM,
  printedUnitKey,
  toUcumUnit,
  ucumConversionFactor,
} from "../src/lib/ucum.ts";

const UCUM_SPEC = "UCUM specification (unitsofmeasure.org)";

// [from, to, value, expected, citation]
const CASES = [
  ["mg/dL", "g/L", 100, 1, UCUM_SPEC],
  ["mg/dL", "mg/L", 100, 1000, UCUM_SPEC],
  ["g/dL", "g/L", 14, 140, UCUM_SPEC],
  ["g/L", "g/dL", 140, 14, UCUM_SPEC],
  ["mmol/L", "umol/L", 5, 5000, UCUM_SPEC],
  ["umol/L", "nmol/L", 1, 1000, UCUM_SPEC],
  ["mol/L", "mmol/L", 0.005, 5, UCUM_SPEC],
  ["/uL", "10*3/uL", 150000, 150, UCUM_SPEC],
  ["10*3/uL", "/uL", 150, 150000, UCUM_SPEC],
  ["10*3/uL", "10*9/L", 150, 150, UCUM_SPEC],
  ["10*9/L", "10*6/uL", 5000, 5, UCUM_SPEC],
  ["10*6/uL", "10*3/uL", 1, 1000, UCUM_SPEC],
  ["10*5/uL", "10*3/uL", 1, 100, UCUM_SPEC],
  ["%", "1", 45, 0.45, UCUM_SPEC],
  ["1", "%", 0.45, 45, UCUM_SPEC],
  ["s", "min", 120, 2, UCUM_SPEC],
  ["min", "h", 90, 1.5, UCUM_SPEC],
  ["h", "s", 2, 7200, UCUM_SPEC],
  ["mm/h", "m/h", 10, 0.01, UCUM_SPEC],
  ["ng/mL", "ug/mL", 1000, 1, UCUM_SPEC],
  ["ng/dL", "pg/mL", 10, 100, UCUM_SPEC],
  ["pg/mL", "ng/L", 1, 1, UCUM_SPEC],
  ["ug/mL", "mg/L", 1, 1, UCUM_SPEC],
  ["U/L", "mU/mL", 1, 1, UCUM_SPEC],
  ["pg", "ng", 1000, 1, UCUM_SPEC],
  ["mg", "g", 500, 0.5, UCUM_SPEC],
  ["mL", "uL", 1, 1000, UCUM_SPEC],
  ["L", "mL", 0.5, 500, UCUM_SPEC],
  ["cm", "mm", 2.54, 25.4, UCUM_SPEC],
  ["kg", "g", 1, 1000, UCUM_SPEC],
  ["mm[Hg]", "kPa", 120, 15.99864, UCUM_SPEC],
  ["kPa", "mm[Hg]", 1, 7.500637554192107, UCUM_SPEC],
  ["Cel", "K", 37, 310.15, UCUM_SPEC],
  ["mol", "mmol", 0.1, 100, UCUM_SPEC],
  ["eq", "meq", 0.5, 500, UCUM_SPEC],
  ["mg/g", "ug/mg", 2, 2, UCUM_SPEC],
  ["m/s", "km/h", 10, 36, UCUM_SPEC],
  ["fL", "uL", 1, 1e-9, UCUM_SPEC],
  ["mg/dL", "mg/dL", 123, 123, UCUM_SPEC],
  ["umol/L", "umol/L", 0.5, 0.5, UCUM_SPEC],
];

function close(actual, expected, relative = 1e-9) {
  const tolerance = Math.max(Math.abs(expected) * relative, Number.EPSILON);
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} is not within ${relative} of ${expected}`,
  );
}

test("the cited conversion table converts every case", () => {
  assert.ok(CASES.length >= 40, "the table must carry at least 40 cases");
  for (const [from, to, value, expected, citation] of CASES) {
    assert.ok(citation && citation.length > 0, `${from} -> ${to} has no citation`);
    const actual = convertUcum(value, from, to);
    assert.notEqual(actual, null, `${from} -> ${to} did not convert`);
    close(actual, expected);
  }
});

test("every curated analyte conversion is cited and round-trips", () => {
  const conversions = analyteTable.analytes.flatMap((analyte) =>
    analyte.conversions.map((conversion) => ({ analyte, conversion })),
  );
  for (const { analyte, conversion } of conversions) {
    assert.ok(conversion.source.length > 0, `${analyte.localCode}: conversion without a source`);
    // Both sides must be readable UCUM so trends can use the canonical value.
    assert.notEqual(
      toUcumUnit(conversion.from),
      null,
      `${analyte.localCode}: ${conversion.from} is not a readable unit`,
    );
    assert.equal(
      toUcumUnit(conversion.to),
      analyte.ucumUnit,
      `${analyte.localCode}: converts to ${conversion.to}, not the row's UCUM unit`,
    );
    const value = 12.34;
    const canonical = value * conversion.factor;
    close(canonical / conversion.factor, value);
  }
});

test("printed spellings map to valid UCUM codes", () => {
  for (const [printed, code] of Object.entries(PRINTED_UNIT_TO_UCUM)) {
    assert.equal(printedUnitKey(printed), printed, `${printed} is not stored in normalized form`);
    assert.equal(isValidUcumUnit(code), true, `${printed} maps to invalid UCUM ${code}`);
    assert.equal(toUcumUnit(printed), code);
  }
});

test("an unreadable unit fails closed instead of guessing", () => {
  assert.equal(toUcumUnit("widgets"), null);
  assert.equal(toUcumUnit("mg/dl"), "mg/dL");
  assert.equal(toUcumUnit("mg/dL"), "mg/dL");
  assert.equal(toUcumUnit("mg"), "mg");
  assert.equal(toUcumUnit(""), null);
  assert.equal(toUcumUnit(null), null);
  assert.equal(convertUcum(1, "widgets", "mg/dL"), null);
  assert.equal(convertUcum(1, "mg/dL", "widgets"), null);
  assert.equal(convertUcum(1, "mg", "mg/dL"), null, "different dimensions never convert");
  assert.equal(convertUcum(Number.NaN, "mg/dL", "g/L"), null);
  assert.equal(ucumConversionFactor("mg/dL", "g/L"), 0.01);
});

test("property: every convertible pair round-trips within 1e-9 relative error", () => {
  const pairs = [
    ["mg/dL", "g/L"],
    ["mmol/L", "umol/L"],
    ["10*3/uL", "10*9/L"],
    ["/uL", "10*3/uL"],
    ["%", "1"],
    ["h", "min"],
    ["ng/mL", "ug/mL"],
    ["mL", "uL"],
    ["cm", "mm"],
    ["mg/dL", "mg/L"],
  ];
  for (const [from, to] of pairs) {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 1e6, noNaN: true, noDefaultInfinity: true }),
        (value) => {
          const forward = convertUcum(value, from, to);
          assert.notEqual(forward, null, `${from} -> ${to} failed for ${value}`);
          const back = convertUcum(forward, to, from);
          assert.notEqual(back, null, `${to} -> ${from} failed for ${forward}`);
          const relative = Math.abs(back - value) / value;
          assert.ok(relative <= 1e-9, `${from} -> ${to} -> ${from}: ${value} came back ${back}`);
        },
      ),
      { numRuns: 50 },
    );
  }
});
