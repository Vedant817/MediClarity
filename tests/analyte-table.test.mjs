// P4 T4.1 - the curated analyte table and its loader.
//
// This is the safety surface of the table: the codes a patient's document is
// mapped onto, the names that resolve to them, and the critical bounds that
// escalate. The checks here are about what happens when the data is wrong, not
// only that loading succeeds: an unknown name must stay unknown, a bound must
// never exist without a citation, and the codes behind the escalation analytes
// must not drift silently between curations.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AnalyteTableError,
  analytesWithCriticalBounds,
  analyteTable,
  findAnalyteByName,
  getAnalyteByLoinc,
  getAnalyteByLocalCode,
  getAnalytesByCanonicalName,
  normalizeAnalyteName,
  parseAnalyteTable,
  validateAnalyteTable,
} from "../src/lib/analyte-table.ts";

test("the table loads, validates, and covers the planned analyte list", () => {
  assert.ok(analyteTable.analytes.length >= 60, "the plan requires at least 60 analytes");
  assert.equal(analyteTable.review.status, "double_checked");
  for (const analyte of analyteTable.analytes) {
    assert.ok(analyte.loincLongName, `${analyte.localCode} has a code but no long name`);
    assert.ok(analyte.conversions.length === 0 || analyte.conversions.every((c) => c.source));
  }
});

test("the escalation analytes carry the codes the lookup service returned", () => {
  // Pinned so a regenerated table cannot silently re-point an escalation at a
  // different concept. Values are what the NLM LOINC service returned on
  // 2026-10-15; the second review pass re-derives them independently.
  const pinned = {
    "MC-HB": "718-7",
    "MC-PLT": "777-3",
    "MC-WBC": "6690-2",
    "MC-K": "2823-3",
    "MC-NA": "2951-2",
    "MC-CA": "17861-6",
    "MC-CREA": "2160-0",
    "MC-INR": "6301-6",
    "MC-GLU-F": "1558-6",
    "MC-GLU-PP": "1521-4",
    "MC-GLU-R": "2345-7",
    "MC-ANC": "751-8",
    "MC-MG": "19123-9",
    "MC-LACT": "32693-4",
    "MC-PHOS": "2777-1",
    "MC-AST": "1920-8",
    "MC-ALT": "1742-6",
    "MC-BUN": "3094-0",
    "MC-HCT": "4544-3",
    "MC-HCO3": "1963-8",
  };
  for (const [localCode, loinc] of Object.entries(pinned)) {
    const analyte = getAnalyteByLocalCode(localCode);
    assert.ok(analyte, `${localCode} missing from the table`);
    assert.equal(analyte.loinc, loinc, `${localCode} changed LOINC code`);
  }
});

test("a critical bound exists only with a citation, a unit and a basis", () => {
  const withBounds = analytesWithCriticalBounds();
  assert.ok(withBounds.length >= 10, "the cited call-back bounds must survive curation");
  for (const analyte of analyteTable.analytes) {
    const hasBound = analyte.criticalLow !== null || analyte.criticalHigh !== null;
    if (!hasBound) {
      assert.equal(analyte.criticalBasis, null, `${analyte.localCode}: a basis without a bound`);
      assert.equal(analyte.sourceRefs.length, 0, `${analyte.localCode}: sources without a bound`);
      continue;
    }
    assert.ok(analyte.criticalUnit, `${analyte.localCode}: bound without a unit`);
    assert.ok(analyte.criticalBasis, `${analyte.localCode}: bound without a basis`);
    assert.ok(analyte.sourceRefs.length > 0, `${analyte.localCode}: bound without a citation`);
    for (const ref of analyte.sourceRefs) {
      const source = analyteTable.sources[ref];
      assert.ok(source, `${analyte.localCode}: unknown source ${ref}`);
      assert.match(source.url, /^https:\/\//, `${ref} must cite an https source`);
      assert.match(
        source.retrieved,
        /^\d{4}-\d{2}-\d{2}$/,
        `${ref} must record its retrieval date`,
      );
    }
  }
});

test("the published bounds are the conservative ends of the cited lists", () => {
  // These numbers are the product decision, made from the cited lists and
  // recorded here so a future edit is a deliberate change, not a drift.
  const expected = {
    "MC-K": { low: 2.9, high: 6.0 },
    "MC-NA": { low: 120, high: 155 },
    "MC-GLU-F": { low: 50, high: 400 },
    "MC-HB": { low: 7.0, high: 20.0 },
    "MC-PLT": { low: 40.0, high: 1000.0 },
    "MC-WBC": { low: 2.0, high: 30.0 },
    "MC-ANC": { low: 0.5, high: null },
    "MC-INR": { low: null, high: 4.0 },
    "MC-CA": { low: 7.0, high: 12.0 },
    "MC-MG": { low: 1.2, high: 4.7 },
    "MC-PHOS": { low: 1.1, high: null },
    "MC-LACT": { low: null, high: 3.9 },
    "MC-AST": { low: null, high: 1000 },
    "MC-ALT": { low: null, high: 1000 },
    "MC-BUN": { low: null, high: 100 },
    "MC-HCT": { low: 18, high: 55 },
    "MC-HCO3": { low: 10, high: 40 },
  };
  // The unit is half of every bound: a value compared against a bound in a
  // different unit is not conservative, it is simply wrong. Each bounded row's
  // criticalUnit is pinned here so a unit swap cannot pass as a value edit.
  const expectedUnits = {
    "MC-K": "mmol/L",
    "MC-NA": "mmol/L",
    "MC-GLU-F": "mg/dL",
    "MC-HB": "g/dL",
    "MC-PLT": "10^3/uL",
    "MC-WBC": "10^3/uL",
    "MC-ANC": "10^3/uL",
    "MC-INR": "ratio",
    "MC-CA": "mg/dL",
    "MC-MG": "mg/dL",
    "MC-PHOS": "mg/dL",
    "MC-LACT": "mmol/L",
    "MC-AST": "U/L",
    "MC-ALT": "U/L",
    "MC-BUN": "mg/dL",
    "MC-HCT": "%",
    "MC-HCO3": "mmol/L",
  };
  assert.equal(
    Object.keys(expectedUnits).length,
    Object.keys(expected).length,
    "every pinned bound needs a pinned unit",
  );
  for (const [localCode, bounds] of Object.entries(expected)) {
    const analyte = getAnalyteByLocalCode(localCode);
    assert.ok(analyte, `${localCode} missing`);
    assert.equal(analyte?.criticalLow, bounds.low, `${localCode} low bound`);
    assert.equal(analyte?.criticalHigh, bounds.high, `${localCode} high bound`);
    assert.equal(analyte?.criticalUnit, expectedUnits[localCode], `${localCode} bound unit`);
  }
  // Analytes with no cited adult bound must not pretend to have one.
  for (const localCode of ["MC-CREA", "MC-BILI-T", "MC-TNI", "MC-FT4", "MC-PT"]) {
    const analyte = getAnalyteByLocalCode(localCode);
    assert.equal(analyte?.criticalLow, null, `${localCode} must not claim a low bound`);
    assert.equal(analyte?.criticalHigh, null, `${localCode} must not claim a high bound`);
  }
});

test("printed names resolve to exactly one analyte", () => {
  // Every alias in the table is unique (the loader refuses to load otherwise),
  // and the printouts this product has actually met resolve to the right row.
  const cases = [
    ["Hemoglobin", "MC-HB"],
    ["Hb%", "MC-HB"],
    ["S. K+", "MC-K"],
    ["Serum Na", "MC-NA"],
    ["RBS", "MC-GLU-R"],
    ["GRBS", "MC-GLU-R"],
    ["BSL", "MC-GLU-R"],
    ["Blood Sugar Random", "MC-GLU-R"],
    ["FBS", "MC-GLU-F"],
    ["PPBS", "MC-GLU-PP"],
    ["SGPT", "MC-ALT"],
    ["SGOT", "MC-AST"],
    ["TLC", "MC-WBC"],
    ["PCV", "MC-HCT"],
    ["25-OH Vitamin D", "MC-VITD"],
    ["Creat", "MC-CREA"],
    ["B. Urea", "MC-UREA"],
    ["BUN", "MC-BUN"],
    ["Uric Acid", "MC-URATE"],
    ["A/G Ratio", "MC-AG"],
    ["Free T4", "MC-FT4"],
    ["T4 Free", "MC-FT4"],
    ["Total T3", "MC-T3"],
    ["Anti-TPO", "MC-TPO"],
    ["Bicarbonate", "MC-HCO3"],
    ["HCO3", "MC-HCO3"],
  ];
  for (const [printed, localCode] of cases) {
    assert.equal(
      findAnalyteByName(printed)?.localCode,
      localCode,
      `${printed} did not resolve to ${localCode}`,
    );
  }
});

test("an unknown printed name stays unknown", () => {
  // Fail-closed: a name the table does not know must not be rounded to a
  // nearby analyte. Each of these would be a real mis-mapping.
  const unknowns = [
    "Hemogobin", // a misspelling; fuzzy matching is deliberately absent
    "Glucose 6 Phosphate Dehydrogenase",
    "Glucose-6-phosphate dehydrogenase",
    "Vitamin K",
    "D-dimer",
    "Lipase",
    "Amylase",
    "Homocysteine",
    "Urine Culture",
    "CO2", // blood-gas rows print pCO2; bare CO2 is deliberately not an alias
    "",
    "   ",
    "Total Leucocyte Count Differential",
  ];
  for (const printed of unknowns) {
    assert.equal(findAnalyteByName(printed), null, `"${printed}" must not resolve to an analyte`);
  }
});

test("names that share a stem resolve apart, not together", () => {
  assert.equal(findAnalyteByName("Total Protein")?.localCode, "MC-TP");
  assert.equal(findAnalyteByName("Urine Protein")?.localCode, "MC-UPROT");
  assert.equal(findAnalyteByName("Protein")?.localCode, undefined);
  assert.equal(findAnalyteByName("Total Bilirubin")?.localCode, "MC-BILI-T");
  assert.equal(findAnalyteByName("Direct Bilirubin")?.localCode, "MC-BILI-D");
  assert.equal(findAnalyteByName("Bilirubin Indirect")?.localCode, "MC-BILI-I");
  assert.equal(findAnalyteByName("Neutrophils")?.localCode, "MC-NEUT");
  assert.equal(findAnalyteByName("Absolute Neutrophil Count")?.localCode, "MC-ANC");
  assert.equal(findAnalyteByName("Absolute Lymphocyte Count")?.localCode, "MC-ALC");
  assert.equal(findAnalyteByName("PT")?.localCode, "MC-PT");
  assert.equal(findAnalyteByName("INR")?.localCode, "MC-INR");
  assert.equal(findAnalyteByName("T4")?.localCode, "MC-T4");
  assert.equal(findAnalyteByName("FT4")?.localCode, "MC-FT4");
});

test("canonical-name lookup is explicit and order-independent", () => {
  // The bare "glucose" key is claimed by MC-GLU-R's alias; the other rows in
  // the series can never win it, whichever order they appear in the file.
  // validateAnalyteTable() refuses the table if that binding is lost.
  assert.equal(findAnalyteByName("Glucose")?.localCode, "MC-GLU-R");
  assert.equal(findAnalyteByName("A/G Ratio")?.localCode, "MC-AG");
  for (const analyte of analyteTable.analytes) {
    const resolved = findAnalyteByName(analyte.canonicalName);
    assert.equal(
      resolved?.canonicalName,
      analyte.canonicalName,
      `canonical name "${analyte.canonicalName}" resolves outside its group`,
    );
  }
});

test("glucose collection names stay one series and keep their own rows", () => {
  const series = getAnalytesByCanonicalName("Glucose");
  assert.equal(series.length, 3);
  assert.deepEqual(series.map((a) => a.localCode).sort(), ["MC-GLU-F", "MC-GLU-PP", "MC-GLU-R"]);
  // The bounds are shared across the series: all three are blood glucose.
  for (const analyte of series) {
    assert.equal(analyte.criticalLow, 50);
    assert.equal(analyte.criticalHigh, 400);
    assert.equal(analyte.criticalUnit, "mg/dL");
  }
});

test("the CBC rows declare the method their codes are specific to", () => {
  // These codes name the automated-count method; storing the value under a
  // method-free code would overstate what the document says.
  for (const localCode of [
    "MC-RBC",
    "MC-WBC",
    "MC-PLT",
    "MC-HCT",
    "MC-MCV",
    "MC-MCH",
    "MC-MCHC",
    "MC-RDW",
    "MC-ANC",
    "MC-ALC",
    "MC-MPV",
  ]) {
    const analyte = getAnalyteByLocalCode(localCode);
    assert.equal(analyte?.method, "automated count", `${localCode} must name its method`);
  }
  assert.equal(getAnalyteByLocalCode("MC-K")?.method, null);
  assert.equal(getAnalyteByLocalCode("MC-TSH")?.method, null);
});

test("lookup by code and the name index stay consistent", () => {
  const analyte = getAnalyteByLocalCode("MC-K");
  assert.ok(analyte);
  assert.equal(getAnalyteByLoinc("2823-3")?.localCode, "MC-K");
  assert.equal(getAnalyteByLoinc("99999-9"), null);
  assert.equal(getAnalyteByLocalCode("MC-NOPE"), null);
  const protein = findAnalyteByName("total protein");
  assert.ok(protein);
  assert.equal(getAnalyteByLoinc(protein.loinc ?? ""), protein);
});

test("name normalization matches the normalizer the mapper uses", () => {
  assert.equal(normalizeAnalyteName("  S. K+  "), "s k+");
  assert.equal(normalizeAnalyteName("Albumin_Globulin"), "albumin globulin");
  assert.equal(normalizeAnalyteName("HbA1c"), "hba1c");
});

test("the loader refuses a bound that lost its citation", () => {
  // The loader's own guard, exercised directly: this is the check that would
  // have caught a hand-edited table adding 7.0 as a potassium bound with no
  // source behind it, or reusing an alias for a second analyte.
  const clone = () => JSON.parse(JSON.stringify(analyteTable));

  const noCitation = clone();
  for (const analyte of noCitation.analytes) {
    if (analyte.localCode === "MC-PLT") analyte.sourceRefs = [];
  }
  assert.throws(() => validateAnalyteTable(noCitation), AnalyteTableError);

  const noUnit = clone();
  for (const analyte of noUnit.analytes) {
    if (analyte.localCode === "MC-K") analyte.criticalUnit = null;
  }
  assert.throws(() => validateAnalyteTable(noUnit), AnalyteTableError);

  const duplicateAlias = clone();
  for (const analyte of duplicateAlias.analytes) {
    if (analyte.localCode === "MC-MG") analyte.aliases.push("potassium");
  }
  assert.throws(() => validateAnalyteTable(duplicateAlias), AnalyteTableError);

  const reversedBounds = clone();
  for (const analyte of reversedBounds.analytes) {
    if (analyte.localCode === "MC-NA") [analyte.criticalLow, analyte.criticalHigh] = [160, 120];
  }
  assert.throws(() => validateAnalyteTable(reversedBounds), AnalyteTableError);

  const unknownRef = clone();
  for (const analyte of unknownRef.analytes) {
    if (analyte.localCode === "MC-HB") analyte.sourceRefs = ["NOT_A_SOURCE"];
  }
  assert.throws(() => validateAnalyteTable(unknownRef), AnalyteTableError);

  // A sourceRef that only exists on Object.prototype must not count as a
  // citation ("toString" in sources is true; Object.hasOwn is not).
  const protoRef = clone();
  for (const analyte of protoRef.analytes) {
    if (analyte.localCode === "MC-K") analyte.sourceRefs = ["toString"];
  }
  assert.throws(() => validateAnalyteTable(protoRef), AnalyteTableError);

  // Aliases and canonical names share one lookup namespace: an alias equal to
  // another row's canonical name would silently re-point that name.
  const canonicalCollision = clone();
  for (const analyte of canonicalCollision.analytes) {
    if (analyte.localCode === "MC-K") analyte.aliases.push("a/g ratio");
  }
  assert.throws(() => validateAnalyteTable(canonicalCollision), AnalyteTableError);

  // A LOINC code must arrive with all of its descriptive fields, and those
  // fields must not linger once the code is gone.
  const halfCode = clone();
  for (const analyte of halfCode.analytes) {
    if (analyte.localCode === "MC-K") analyte.loincComponent = null;
  }
  assert.throws(() => validateAnalyteTable(halfCode), AnalyteTableError);

  const orphanedName = clone();
  for (const analyte of orphanedName.analytes) {
    if (analyte.localCode === "MC-K") analyte.loinc = null;
  }
  assert.throws(() => validateAnalyteTable(orphanedName), AnalyteTableError);

  // Bounds on a urine row, non-positive bounds, and self-conversions are all
  // shapes the shipped table never uses; a future edit must not sneak one in.
  const urineBound = clone();
  for (const analyte of urineBound.analytes) {
    if (analyte.localCode === "MC-UGLU") {
      analyte.criticalLow = 0.5;
      analyte.criticalUnit = "mg/dL";
      analyte.criticalBasis = "bogus";
      analyte.sourceRefs = ["MAYO"];
    }
  }
  assert.throws(() => validateAnalyteTable(urineBound), AnalyteTableError);

  const zeroBound = clone();
  for (const analyte of zeroBound.analytes) {
    if (analyte.localCode === "MC-K") analyte.criticalLow = 0;
  }
  assert.throws(() => validateAnalyteTable(zeroBound), AnalyteTableError);

  const selfConversion = clone();
  for (const analyte of selfConversion.analytes) {
    if (analyte.localCode === "MC-K") {
      analyte.conversions = [{ from: "mmol/L", to: "mmol/L", factor: 1, source: "bogus" }];
    }
  }
  assert.throws(() => validateAnalyteTable(selfConversion), AnalyteTableError);

  // A shared canonical name with no alias binding it would resolve by file
  // order; glucose must keep its explicit "glucose" -> MC-GLU-R binding.
  const unboundSeries = clone();
  for (const analyte of unboundSeries.analytes) {
    if (analyte.localCode === "MC-GLU-R") {
      analyte.aliases = analyte.aliases.filter((alias) => alias !== "glucose");
    }
  }
  assert.throws(() => validateAnalyteTable(unboundSeries), AnalyteTableError);

  // The untouched copy still passes, so the guard is not rejecting everything.
  validateAnalyteTable(clone());
});

test("the loader's schema enforces the citation contract", () => {
  // The build script runs parseAnalyteTable() over the exact object it is
  // about to write; these are the schema-level rules it relies on.
  const clone = () => JSON.parse(JSON.stringify(analyteTable));

  const httpSource = clone();
  httpSource.sources.CLEV.url = "http://clevelandcliniclabs.com/whatever";
  assert.throws(() => parseAnalyteTable(httpSource));

  const badDate = clone();
  badDate.sources.CLEV.retrieved = "15/10/2026";
  assert.throws(() => parseAnalyteTable(badDate));

  // The untouched copy parses through the same entry point the build uses.
  assert.equal(parseAnalyteTable(clone()).analytes.length, analyteTable.analytes.length);
});
