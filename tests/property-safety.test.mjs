// ADR-0042: deterministic property-based safety tests with shrinking (zero deps).
// Inspired by Blood's std.Tape replayable/shrinking tests; prints --replay seed on failure.
import test from "node:test";
import assert from "node:assert/strict";
import { groundExtractedLabsToOcr } from "../src/server/llm/grounding.ts";
import { importFhirBundle } from "../src/lib/interop/fhir-import.ts";
import { parsePrintedRange } from "../src/lib/range-parse.ts";
import { Hl7ParseError, parseHl7OruR01 } from "../src/lib/interop/hl7-oru.ts";
import {
  TranslationIntegrityError,
  maskClinicalTokens,
  restoreAndVerifyClinicalTokens,
} from "../src/lib/expansion/translation-mask.ts";

// Mulberry32 deterministic PRNG — reproducible across OS/Node versions.
function createRng(seed) {
  let state = seed >>> 0;
  return {
    nextInt(max) {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      const frac = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      return Math.floor(frac * max);
    },
    pick(arr) {
      return arr[this.nextInt(arr.length)];
    },
  };
}

function shrinkAndThrow(label, seed, input, predicate) {
  let minimal = input;
  if (typeof minimal === "string") {
    let changed = true;
    while (changed && minimal.length > 0) {
      changed = false;
      for (const candidate of [
        minimal.slice(0, Math.floor(minimal.length / 2)),
        minimal.slice(1),
        minimal.slice(0, -1),
      ]) {
        if (!predicate(candidate)) {
          minimal = candidate;
          changed = true;
          break;
        }
      }
    }
  }
  assert.fail(
    `Property "${label}" failed (seed=${seed}). Minimal counterexample: ${JSON.stringify(minimal)}`,
  );
}

const DEFAULT_SEED = 20261226;

test("property: groundExtractedLabsToOcr never keeps invented refMin/refMax/refText (300 cases)", () => {
  const rng = createRng(DEFAULT_SEED);
  for (let i = 0; i < 300; i += 1) {
    const val = Number((1 + rng.nextInt(400) / 10).toFixed(1));
    const inventedLow = 500 + rng.nextInt(200);
    const inventedHigh = inventedLow + 1 + rng.nextInt(50);
    const ocr = `Date: 2026-12-26\nPatient: Synthetic\nHemoglobin ${val} g/dL`;
    const refMin = i % 3 === 0 ? null : inventedLow;
    const refMax = i % 3 === 0 ? null : inventedHigh;
    const refText = i % 2 === 0 ? `${inventedLow} - ${inventedHigh}` : null;
    const hasInvented = refMin !== null || refMax !== null || refText !== null;
    const [out] = groundExtractedLabsToOcr(
      [
        {
          test: "Hemoglobin",
          value: val,
          unit: "g/dL",
          refMin,
          refMax,
          refText,
          flag: "high",
          printedCritical: false,
          source: "ocr",
        },
      ],
      ocr,
    );
    assert.equal(out.refMin, undefined, `seed=${DEFAULT_SEED} i=${i} kept invented refMin`);
    assert.equal(out.refMax, undefined, `seed=${DEFAULT_SEED} i=${i} kept invented refMax`);
    assert.equal(out.refText, undefined, `seed=${DEFAULT_SEED} i=${i} kept invented refText`);
    assert.equal(out.referenceRangeSource, "missing");
    assert.equal(out.flag, "unknown");
    assert.equal(out.groundingFailed, hasInvented);
  }
});

test("property: importFhirBundle never flags abnormal when range is missing or unit mismatches (250 cases)", () => {
  const rng = createRng(DEFAULT_SEED + 1);
  const unitPairs = [
    ["mmol/L", "mg/dL"],
    ["g/dL", "g/L"],
    ["umol/L", "mg/dL"],
    ["%", "g/dL"],
  ];
  for (let i = 0; i < 250; i += 1) {
    const value = 1 + rng.nextInt(200) / 10;
    const [valUnit, rangeUnit] = rng.pick(unitPairs);
    const includeRange = i % 2 === 0;
    const obs = {
      resourceType: "Observation",
      status: "final",
      code: { text: rng.pick(["Glucose, Fasting", "Hemoglobin", "Creatinine"]) },
      valueQuantity: { value, unit: valUnit },
      ...(includeRange
        ? {
            referenceRange: [
              {
                low: { value: rng.nextInt(50), unit: rangeUnit },
                high: { value: 60 + rng.nextInt(100), unit: rangeUnit },
              },
            ],
          }
        : {}),
    };
    const res = importFhirBundle({
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: obs }],
    });
    assert.equal(res.labs.length, 1);
    assert.equal(
      res.labs[0].flag,
      "unknown",
      `seed=${DEFAULT_SEED + 1} i=${i} flagged ${res.labs[0].flag} on ${includeRange ? "mismatched" : "missing"} range`,
    );
  }
});

test("property: parsePrintedRange never throws and never returns min > max (400 cases)", () => {
  const rng = createRng(DEFAULT_SEED + 2);
  const alphabet = "0123456789.-–<>≤≥to mg/dL%\n() ";
  const check = (input) => {
    try {
      const parsed = parsePrintedRange(input);
      if (parsed.min !== undefined && parsed.max !== undefined) {
        return parsed.min <= parsed.max;
      }
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 400; i += 1) {
    const len = rng.nextInt(28);
    let str = "";
    for (let j = 0; j < len; j += 1) str += alphabet[rng.nextInt(alphabet.length)];
    if (!check(str)) shrinkAndThrow("parsePrintedRange", DEFAULT_SEED + 2, str, check);
  }
});

test("property: parseHl7OruR01 only throws Hl7ParseError on malformed messages (300 cases)", () => {
  const rng = createRng(DEFAULT_SEED + 3);
  const tokens = [
    "MSH",
    "|",
    "^~\\&",
    "\r",
    "ORU^R01",
    "OBR",
    "OBX",
    "NM",
    "718-7",
    "12.3",
    "g/dL",
    "BAD",
    "",
  ];
  const check = (input) => {
    try {
      parseHl7OruR01(input);
      return true;
    } catch (err) {
      return err instanceof Hl7ParseError;
    }
  };
  for (let i = 0; i < 300; i += 1) {
    const count = 1 + rng.nextInt(14);
    let msg = "";
    for (let j = 0; j < count; j += 1) msg += rng.pick(tokens);
    if (!check(msg)) shrinkAndThrow("parseHl7OruR01", DEFAULT_SEED + 3, msg, check);
  }
});

test("property: translation-mask preserves comparators, values, units, and fails on any mutation (200 cases)", () => {
  const rng = createRng(DEFAULT_SEED + 4);
  const comps = ["< ", "> ", "<= ", ">= ", "≤ ", "≥ ", ""];
  const units = ["g/dL", "mg/dL", "mmol/L", "%", "U/L"];
  for (let i = 0; i < 200; i += 1) {
    const comp = rng.pick(comps);
    const num = (rng.nextInt(999) / 10).toFixed(rng.nextInt(2));
    const unit = rng.pick(units);
    const src = `Result ${comp}${num}${unit === "%" ? "%" : ` ${unit}`} recorded.`;
    const { maskedText, tokens } = maskClinicalTokens(src, { enabled: true });
    assert.ok(tokens.length >= 1, `expected token for ${src}`);
    const restored = restoreAndVerifyClinicalTokens(maskedText, tokens, { enabled: true });
    assert.ok(
      restored.includes(`${comp}${num}${unit === "%" ? "%" : ` ${unit}`}`),
      `lost token in ${src} -> ${restored}`,
    );
    // Dropping a placeholder must always throw TranslationIntegrityError.
    const dropped = maskedText.replace(tokens[0].placeholder, "");
    assert.throws(
      () => restoreAndVerifyClinicalTokens(dropped, tokens, { enabled: true }),
      TranslationIntegrityError,
    );
  }
});
