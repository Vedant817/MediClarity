// P4 T4.2 - the mapping engine's safety surface.
//
// The engine's single promise is that a code is only ever copied out of the
// curated table, and that everything else is an explicit MC-UNMAPPED code with
// no standard code claimed. The property tests below attack that promise with
// arbitrary strings (including Hindi fragments, method words, dipstick units);
// the targeted tests pin the regression cases the clinical and technical
// reviews found: a urinalysis "Glucose 4+" must never become blood glucose,
// an absolute-count neutrophil row must never become the percent row, and
// "Sugar" alone must stay unmapped.
import assert from "node:assert/strict";
import { test } from "node:test";

import fc from "fast-check";

import { analyteTable, findAnalyteByName } from "../src/lib/analyte-table.ts";
import {
  MAPPER_VERSION,
  UNMAPPED_CODE_PREFIX,
  mapPrintedName,
  mappingCandidates,
  normalizePrintedName,
  unmappedAnalyteCode,
} from "../src/lib/analyte-mapper.ts";

const tableLoincs = new Set(analyteTable.analytes.map((analyte) => analyte.loinc));
const tableLocalCodes = new Set(analyteTable.analytes.map((analyte) => analyte.localCode));

function assertInvariants(printedName, mapping) {
  assert.ok(mapping.localCode.length > 0, `"${printedName}" has a local code`);
  assert.ok(
    mapping.confidence === 0 || mapping.confidence === 0.9 || mapping.confidence === 1,
    `"${printedName}" confidence ${mapping.confidence}`,
  );
  assert.equal(mapping.printedName, printedName);
  if (mapping.loinc !== undefined) {
    assert.ok(
      tableLoincs.has(mapping.loinc),
      `"${printedName}" produced LOINC ${mapping.loinc}, which is not in the table`,
    );
    assert.equal(mapping.loinc, mapping.analyte?.loinc);
    assert.equal(mapping.loincLongName, mapping.analyte?.loincLongName);
  }
  if (mapping.method === "none") {
    assert.equal(mapping.confidence, 0, `unmapped "${printedName}" must be confidence 0`);
    assert.equal(mapping.loinc, undefined, `unmapped "${printedName}" must not carry a code`);
    assert.ok(
      mapping.localCode.startsWith(UNMAPPED_CODE_PREFIX),
      `unmapped "${printedName}" must use the MC-UNMAPPED prefix`,
    );
    assert.equal(mapping.localCode, unmappedAnalyteCode(printedName));
  } else {
    assert.ok(mapping.analyte, `mapped "${printedName}" must carry its table row`);
    assert.ok(tableLocalCodes.has(mapping.localCode));
    assert.equal(mapping.localCode, mapping.analyte?.localCode);
  }
}

test("property: an arbitrary name never mints a code, and mapping is deterministic", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 60 }), (printedName) => {
      const mapping = mapPrintedName(printedName);
      assertInvariants(printedName, mapping);

      const again = mapPrintedName(printedName);
      assert.equal(again.localCode, mapping.localCode);
      assert.equal(again.method, mapping.method);
      assert.equal(again.loinc, mapping.loinc);
      assert.equal(again.matchedCandidate, mapping.matchedCandidate);
      assert.equal(again.provenance, mapping.provenance);
    }),
    { numRuns: 500 },
  );
});

test("property: mixed Hindi/English/method fragments never mint a code", () => {
  const fragments = [
    "glucose",
    "sugar",
    "fasting",
    "random",
    "pp",
    "fbs",
    "rbs",
    "bsl",
    "ग्लूकोज",
    "शुगर",
    "हीमोग्लोबिन",
    "क",
    "(",
    ")",
    "mg/dL",
    "+",
    "4+",
    "urine",
    "absolute",
    "neutrophils",
    "lymphocytes",
    "t4",
    "free",
    "hba1c",
    "hb",
    "s.k+",
    ".",
    ",",
    "-",
    "20",
    "10^3/uL",
    "serum",
  ];
  const structured = fc
    .array(fc.constantFrom(...fragments), { maxLength: 8 })
    .map((parts) => parts.join(" "));
  fc.assert(
    fc.property(structured, (printedName) => {
      assertInvariants(printedName, mapPrintedName(printedName));
    }),
    { numRuns: 400 },
  );
});

test("property: the candidate list stays bounded and the matched candidate is real", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), (printedName) => {
      const candidates = mappingCandidates(printedName);
      const base = normalizePrintedName(printedName);
      if (base === "") {
        assert.deepEqual(candidates, [], "an empty name has no candidates");
        assert.equal(mapPrintedName(printedName).method, "none");
        return;
      }
      assert.equal(candidates[0], base, "the base form is always the first candidate");
      assert.ok(candidates.length <= 24, "the closure is bounded");

      const mapping = mapPrintedName(printedName);
      if (mapping.method === "exact_alias") {
        assert.ok(candidates.includes(mapping.matchedCandidate), "the matched candidate is listed");
        assert.equal(
          findAnalyteByName(mapping.matchedCandidate)?.localCode,
          mapping.localCode,
          "the candidate maps to the reported row",
        );
      }
    }),
    { numRuns: 300 },
  );
});

test("every alias in the table maps to its own row", () => {
  let aliasCount = 0;
  for (const analyte of analyteTable.analytes) {
    for (const alias of analyte.aliases) {
      aliasCount += 1;
      const mapping = mapPrintedName(alias);
      assert.equal(mapping.localCode, analyte.localCode, `alias "${alias}"`);
      assert.notEqual(mapping.method, "none", `alias "${alias}" is mapped`);
    }
    const byCanonical = mapPrintedName(analyte.canonicalName);
    assert.equal(
      byCanonical.analyte?.canonicalName,
      analyte.canonicalName,
      `canonical name "${analyte.canonicalName}"`,
    );
  }
  assert.ok(aliasCount >= 300, `the table carries a real alias surface (${aliasCount})`);
});

test("glucose: the qualifier decides the row, and ambiguity fails closed", () => {
  // The exact alias for the bare blood name is the random row.
  assert.equal(mapPrintedName("Glucose").localCode, "MC-GLU-R");
  assert.equal(mapPrintedName("Blood Glucose").localCode, "MC-GLU-R");
  assert.equal(mapPrintedName("Glucose", { unit: "mg/dL" }).localCode, "MC-GLU-R");

  // Name-borne qualifiers.
  assert.equal(mapPrintedName("Fasting Blood Sugar").localCode, "MC-GLU-F");
  assert.equal(mapPrintedName("Glucose (Fasting)").localCode, "MC-GLU-F");
  assert.equal(mapPrintedName("Glucose, Fasting").localCode, "MC-GLU-F");
  assert.equal(mapPrintedName("Post Prandial Glucose").localCode, "MC-GLU-PP");
  assert.equal(mapPrintedName("Glucose (2 hours)").localCode, "MC-GLU-PP");
  assert.equal(mapPrintedName("Glucose Random").localCode, "MC-GLU-R");

  // Section headers decide a bare name.
  assert.equal(mapPrintedName("Glucose", { sectionContext: "FASTING" }).localCode, "MC-GLU-F");
  assert.equal(
    mapPrintedName("Glucose", { sectionContext: "POST PRANDIAL" }).localCode,
    "MC-GLU-PP",
  );
  assert.equal(mapPrintedName("Blood Sugar", { sectionContext: "RANDOM" }).localCode, "MC-GLU-R");

  // A qualifier carried by the name beats a contradicting header.
  assert.equal(mapPrintedName("RBS", { sectionContext: "FASTING" }).localCode, "MC-GLU-R");
  assert.equal(mapPrintedName("FBS", { sectionContext: "RANDOM" }).localCode, "MC-GLU-F");

  // "Sugar" alone is the playbook's ambiguous case: no code is claimed, and
  // the same printout always yields the same local code.
  const sugar = mapPrintedName("Sugar");
  assert.equal(sugar.method, "none");
  assert.ok(sugar.localCode.startsWith(UNMAPPED_CODE_PREFIX));
  assert.equal(mapPrintedName("Sugar").localCode, sugar.localCode);
  assert.equal(mapPrintedName("  SUGAR ").localCode, sugar.localCode);
});

test("glucose: a dipstick or urine section never becomes blood glucose", () => {
  // Clinical review F10: a urinalysis "Glucose 4+" must not read as 4 mg/dL.
  const dipstick = mapPrintedName("Glucose", { unit: "4+" });
  assert.equal(dipstick.localCode, "MC-UGLU");
  assert.equal(dipstick.method, "context");
  assert.equal(mapPrintedName("Glucose", { unit: "+" }).localCode, "MC-UGLU");
  assert.equal(mapPrintedName("Glucose", { unit: "Negative" }).localCode, "MC-UGLU");
  assert.equal(mapPrintedName("Glucose", { sectionContext: "URINE ROUTINE" }).localCode, "MC-UGLU");
  assert.equal(mapPrintedName("Sugar", { sectionContext: "URINALYSIS" }).localCode, "MC-UGLU");

  // The specimen is the stronger signal: a dipstick unit beats a header.
  assert.equal(
    mapPrintedName("Glucose", { unit: "2+", sectionContext: "FASTING" }).localCode,
    "MC-UGLU",
  );

  // The urine row carries no critical bound, so the reading cannot escalate to
  // a call-your-doctor banner through the blood-glucose bounds.
  const urineGlucose = analyteTable.analytes.find((a) => a.localCode === "MC-UGLU");
  assert.equal(urineGlucose?.criticalLow, null);
  assert.equal(urineGlucose?.criticalHigh, null);
});

test("absolute counts resolve by word or unit, not by guess", () => {
  // Clinical review F13: "(Absolute)" and a 10^3/uL unit both mean the count
  // row, never the percent row.
  assert.equal(mapPrintedName("Neutrophils (Absolute)").localCode, "MC-ANC");
  assert.equal(mapPrintedName("Neutrophils", { unit: "10^3/uL" }).localCode, "MC-ANC");
  assert.equal(mapPrintedName("Absolute Lymphocyte Count").localCode, "MC-ALC");
  assert.equal(mapPrintedName("Lymphocytes", { unit: "x10^3/uL" }).localCode, "MC-ALC");
  assert.equal(mapPrintedName("Lymphocytes (Absolute)").localCode, "MC-ALC");

  // Without a signal the bare name stays the row the table lists: percent.
  assert.equal(mapPrintedName("Neutrophils").localCode, "MC-NEUT");
  assert.equal(mapPrintedName("Lymphocytes", { unit: "%" }).localCode, "MC-LYMPH");
});

test("method words, parentheticals and reversed pairs drop away", () => {
  assert.equal(mapPrintedName("Hb (Colorimetric)").localCode, "MC-HB");
  assert.equal(mapPrintedName("Haemoglobin").localCode, "MC-HB");
  assert.equal(mapPrintedName("Creatinine, Serum").localCode, "MC-CREA");
  assert.equal(mapPrintedName("SGPT (ALT)").localCode, "MC-ALT");
  assert.equal(mapPrintedName("T4 (Free)").localCode, "MC-FT4");
  assert.equal(mapPrintedName("T3 Free").localCode, "MC-FT3");
  assert.equal(mapPrintedName("S. MG").localCode, "MC-MG");
  assert.equal(mapPrintedName("25-OH Vitamin D").localCode, "MC-VITD");
  assert.equal(mapPrintedName("Vitamin D (25-OH)").localCode, "MC-VITD");
  assert.equal(mapPrintedName("Cholesterol, Total").localCode, "MC-CHOL");
  assert.equal(mapPrintedName("Protein", { unit: "1+" }).localCode, "MC-UPROT");

  // A method word only, with nothing left of the name, is not a mapping.
  assert.equal(mapPrintedName("Hexokinase").method, "none");
});

test("the small Devanagari table bridges the common prints", () => {
  assert.equal(normalizePrintedName("ग्लूकोज़"), "glucose");
  assert.equal(mapPrintedName("हीमोग्लोबिन").localCode, "MC-HB");
  assert.equal(mapPrintedName("ग्लूकोज़").localCode, "MC-GLU-R");
  assert.equal(mapPrintedName("शुगर", { sectionContext: "फास्टिंग" }).localCode, "MC-GLU-F");

  // A word outside the table stays Devanagari, matches nothing, and fails open
  // as an explicit unmapped code.
  const unknown = mapPrintedName("यकृत परीक्षण");
  assert.equal(unknown.method, "none");
  assert.ok(unknown.localCode.startsWith(UNMAPPED_CODE_PREFIX));
});

test("provenance says where a code came from", () => {
  assert.equal(MAPPER_VERSION, "curated_v1");
  const mappedName = mapPrintedName("Hb");
  assert.ok(mappedName.provenance.includes("curated_v1"));
  assert.ok(mappedName.provenance.includes("MC-HB"));

  const contextMapping = mapPrintedName("Neutrophils", { unit: "10^3/uL" });
  assert.ok(contextMapping.provenance.includes("absolute-neutrophil-count"));

  const unmapped = mapPrintedName("Zorblax");
  assert.equal(unmapped.loinc, undefined);
  assert.ok(unmapped.provenance.includes("no standard code claimed"));
});
