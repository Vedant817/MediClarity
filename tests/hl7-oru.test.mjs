import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HL7_DEFAULT_MAX_BYTES,
  HL7_DEFAULT_MAX_SEGMENTS,
  Hl7ParseError,
  hl7OruToExtractedLabs,
  parseHl7OruR01,
} from "../src/lib/interop/hl7-oru.ts";
import { extractedLabSchema, normalizeLabs } from "../src/lib/labs.ts";

test("1. parses standard ORU^R01 into ExtractedLab-compatible rows and normalizes cleanly", () => {
  const msg = [
    "MSH|^~\\&|LIS|APOLLO_LAB|MEDICLARITY|APP|20260512093000+0530||ORU^R01|MSG001|P|2.5",
    "PID|1||PAT999^^^LAB^MR||DOE^SYNTHETIC||19850410|F",
    "PV1|1|O|OPD^101",
    "OBR|1|ORD100|FIL100|CBC^Complete Blood Count^L|||20260512084500+0530||||||||||||||||||F",
    "OBX|1|NM|718-7^Hemoglobin^LN||11.2|g/dL|12.0-15.5|L|||F|||20260512084500+0530",
    "OBX|2|NM|4548-4^HbA1c^LOINC||6.8|%|4.0-5.6|H|||F|||20260512084500+0530",
  ].join("\r");

  const parsed = parseHl7OruR01(msg);
  assert.equal(parsed.msh.messageType, "ORU^R01");
  assert.equal(parsed.msh.sendingFacility, "APOLLO_LAB");
  assert.equal(parsed.msh.messageControlId, "MSG001");
  assert.equal(parsed.patient.hasPatientId, true);
  assert.equal(parsed.patient.patientSex, "female");
  assert.equal(parsed.patient.patientAge, 41);
  assert.equal(parsed.visit.present, true);
  assert.equal(parsed.visit.patientClass, "O");
  assert.equal(parsed.orders.length, 1);
  assert.equal(parsed.extractedLabs.length, 2);

  for (const row of parsed.extractedLabs) {
    const validated = extractedLabSchema.safeParse(row);
    assert.equal(validated.success, true);
    assert.equal(row.source, "hl7");
    assert.equal(row.sourceLab, "APOLLO_LAB");
  }

  assert.equal(parsed.extractedLabs[0].rawValue, "11.2");
  assert.equal(parsed.extractedLabs[0].rawUnit, "g/dL");
  assert.equal(parsed.extractedLabs[0].rawRefText, "12.0-15.5");
  assert.deepEqual(parsed.extractedLabs[0].sourceCode, {
    code: "718-7",
    system: "LN",
    display: "Hemoglobin",
  });

  const normalized = normalizeLabs(parsed.extractedLabs);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].source, "hl7");
  assert.equal(normalized[0].flag, "low");
  assert.equal(normalized[1].flag, "high");
  assert.equal(normalized[0].referenceRangeSource, "lab_provided");
});

test("2. handles multiple OBR sections with independent order context and timestamps", () => {
  const msg = [
    "MSH|^~\\&|LIS|METRO_DIAG||MC|20260601120000||ORU^R01|MSG002|P|2.5",
    "PID|1||P100||SYNTHETIC^PATIENT||19900101|M",
    "OBR|1|ORD1|FIL1|LFT^Liver Function Test^L|||20260601090000",
    "OBX|1|NM|AST^SGOT (AST)^99LAB||42|U/L|0-40|H|||F",
    "OBR|2|ORD2|FIL2|KFT^Kidney Function Test^L|||20260601103000",
    "OBX|1|NM|CREAT^Serum Creatinine^99LAB||1.0|mg/dL|0.7-1.3|N|||F",
  ].join("\n");

  const parsed = parseHl7OruR01(msg);
  assert.equal(parsed.orders.length, 2);
  assert.equal(parsed.orders[0].universalServiceId.code, "LFT");
  assert.equal(parsed.orders[0].observations.length, 1);
  assert.equal(parsed.orders[1].universalServiceId.code, "KFT");
  assert.equal(parsed.orders[1].observations.length, 1);
  assert.equal(parsed.extractedLabs[0].orderCode, "LFT");
  assert.equal(parsed.extractedLabs[0].reportDate, "2026-06-01T09:00:00");
  assert.equal(parsed.extractedLabs[1].orderCode, "KFT");
  assert.equal(parsed.extractedLabs[1].reportDate, "2026-06-01T10:30:00");
});

test("3. unescapes HL7 \\F\\, \\S\\, \\T\\, \\R\\, \\E\\, and \\.br\\ after structural splitting", () => {
  const msg = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601120000||ORU^R01|MSG003|P|2.5",
    "OBR|1|O1|F1|PANEL^General^L",
    "OBX|1|TX|COMMENT^Lab\\S\\Comment\\F\\Note^L||Line1\\F\\Pipe\\S\\Caret\\T\\Amp\\R\\Tilde\\E\\Slash\\.br\\Line2||Ref\\S\\Range||A|||F",
    "NTE|1||Sample\\F\\Note\\.br\\Second line",
  ].join("\r");

  const parsed = parseHl7OruR01(msg);
  assert.equal(parsed.observations.length, 1);
  const obs = parsed.observations[0];
  assert.equal(obs.testName, "Lab^Comment|Note");
  assert.equal(obs.rawValue, "Line1|Pipe^Caret&Amp~Tilde\\Slash\nLine2");
  assert.equal(obs.rawRefText, "Ref^Range");
  assert.deepEqual(obs.notes, ["Sample|Note\nSecond line"]);
  assert.equal(parsed.extractedLabs.length, 0);
});

test("4. handles repetition separator ~ in OBX-5 and OBX-8", () => {
  const msg = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601120000||ORU^R01|MSG004|P|2.5",
    "OBR|1|O1|F1|CULT^Culture^L",
    "OBX|1|ST|ORG^Organism Isolated^L||No growth after 24h~No growth after 48h||||||F",
    "OBX|2|NM|K^Potassium^LN||6.9|mmol/L|3.5-5.1|HH~AA|||F",
  ].join("\r");

  const parsed = parseHl7OruR01(msg);
  assert.deepEqual(parsed.observations[0].rawValues, [
    "No growth after 24h",
    "No growth after 48h",
  ]);
  assert.equal(parsed.observations[0].rawValue, "No growth after 24h; No growth after 48h");
  assert.equal(parsed.observations[0].numericValue, undefined);

  assert.deepEqual(parsed.observations[1].abnormalFlags, ["HH", "AA"]);
  assert.equal(parsed.observations[1].flag, "high");
  assert.equal(parsed.observations[1].printedCritical, true);
  assert.equal(parsed.extractedLabs[0].printedCritical, true);
});

test("5. never invents missing reference ranges (preserves unknown flag via normalizeLabs)", () => {
  const msg = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601120000||ORU^R01|MSG005|P|2.5",
    "OBR|1|O1|F1|PANEL^Metabolic^L",
    "OBX|1|NM|GLU^Fasting Blood Sugar^L||118|mg/dL||H|||F",
  ].join("\r");

  const labs = hl7OruToExtractedLabs(msg);
  assert.equal(labs.length, 1);
  assert.equal(labs[0].refMin, undefined);
  assert.equal(labs[0].refMax, undefined);
  assert.equal(labs[0].rawRefText, undefined);
  // Even though OBX-8 carried "H", normalizeLabs refuses to trust an un-ranged flag (N2).
  const normalized = normalizeLabs(labs);
  assert.equal(normalized[0].referenceRangeSource, "not_provided");
  assert.equal(normalized[0].flag, "unknown");
  assert.equal(normalized[0].flagAsPrinted, "high");
});

test("6. separates numeric vs qualitative/inequality OBX values without flattening > or <", () => {
  const msg = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601120000||ORU^R01|MSG006|P|2.5",
    "OBR|1|O1|F1|SERO^Serology & Renal^L",
    "OBX|1|CE|HIV^HIV 1&2 Antibody^L||NR^Non-Reactive^HL70078||Non-Reactive|N|||F",
    "OBX|2|SN|EGFR^eGFR^L||>^60|mL/min/1.73m2|>60|N|||F",
    "OBX|3|SN|PSA^PSA^L||=^2.4|ng/mL|0-4.0|N|||F",
    "OBX|4|NM|VITD^Vitamin D^L||<4.0|ng/mL|30-100|L|||F",
  ].join("\r");

  const parsed = parseHl7OruR01(msg);
  assert.equal(parsed.observations.length, 4);
  assert.equal(parsed.observations[0].rawValue, "Non-Reactive");
  assert.equal(parsed.observations[0].numericValue, undefined);
  assert.equal(parsed.observations[1].numericValue, undefined);
  assert.equal(parsed.observations[1].rawValue, "> 60");
  // Exact SN (`=^2.4`) safely produces numericValue 2.4
  assert.equal(parsed.observations[2].numericValue, 2.4);
  // NM with `<4.0` is censored/inequality text and NOT stripped to 4.0
  assert.equal(parsed.observations[3].numericValue, undefined);
  assert.equal(parsed.observations[3].rawValue, "<4.0");
  assert.equal(parsed.extractedLabs.length, 1);
  assert.equal(parsed.extractedLabs[0].value, 2.4);
});

test("7. preserves Indian laboratory units verbatim and maps via normalizeLabs", () => {
  const msg = [
    "MSH|^~\\&|LIS|SRL_IN||MC|20260601120000||ORU^R01|MSG007|P|2.5",
    "OBR|1|O1|F1|CBC^Complete Blood Count^L",
    "OBX|1|NM|PLT^Platelet Count^L||2.4|lakhs/cumm|1.5 - 4.5|N|||F",
    "OBX|2|NM|RBC^RBC Count^L||4.8|mill/cumm|4.5 - 5.5|N|||F",
    "OBX|3|NM|TSH^TSH^L||3.1|uIU/mL|0.4 - 4.2|N|||F",
  ].join("\r");

  const labs = hl7OruToExtractedLabs(msg, { sourceCountry: "IN" });
  assert.equal(labs.length, 3);
  assert.equal(labs[0].rawUnit, "lakhs/cumm");
  assert.equal(labs[1].rawUnit, "mill/cumm");
  assert.equal(labs[2].rawUnit, "uIU/mL");
  assert.equal(labs[0].sourceCountry, "IN");

  const normalized = normalizeLabs(labs);
  assert.equal(normalized[0].ucumUnit, "10*5/uL");
  assert.equal(normalized[1].ucumUnit, "10*6/uL");
  assert.equal(normalized[2].original.unit, "uIU/mL");
  assert.equal(normalized[2].ucumUnit, "m[IU]/L");
});

test("8. supports non-default MSH encoding delimiters dynamically", () => {
  const msg = [
    "MSH#!$%*#LIS#CUSTOM_LAB##MC#20260601##ORU!R01#MSG008#P#2.5",
    "OBR#1#O1#F1#PANEL!Basic",
    "OBX#1#NM#NA!Sodium!LN##140#mmol/L#135-145#N###F",
  ].join("\r");

  const parsed = parseHl7OruR01(msg);
  assert.equal(parsed.encoding.fieldSep, "#");
  assert.equal(parsed.encoding.componentSep, "!");
  assert.equal(parsed.encoding.repetitionSep, "$");
  assert.equal(parsed.encoding.escapeChar, "%");
  assert.equal(parsed.encoding.subcomponentSep, "*");
  assert.equal(parsed.extractedLabs.length, 1);
  assert.equal(parsed.extractedLabs[0].test, "Sodium");
  assert.equal(parsed.extractedLabs[0].value, 140);
  assert.equal(parsed.extractedLabs[0].sourceCode?.code, "NA");
});

test("9. rejects malformed MSH segments fail-closed", () => {
  assert.throws(
    () => parseHl7OruR01("PID|1||P1"),
    (err) => err instanceof Hl7ParseError && err.code === "MALFORMED_MSH",
  );
  assert.throws(
    () => parseHl7OruR01("MSH|^^\\&|A|B"),
    (err) => err instanceof Hl7ParseError && err.code === "MALFORMED_MSH",
  );
  assert.throws(
    () => parseHl7OruR01("MSH|^~\\&"),
    (err) => err instanceof Hl7ParseError && err.code === "MALFORMED_MSH",
  );
  assert.throws(
    () => parseHl7OruR01(""),
    (err) => err instanceof Hl7ParseError && err.code === "EMPTY_MESSAGE",
  );
});

test("10. rejects non-ORU and non-R01 HL7 message types", () => {
  const adt = "MSH|^~\\&|HIS|HOSP||MC|20260601||ADT^A01|M1|P|2.5\rPID|1||P1";
  const oruR03 = "MSH|^~\\&|HIS|HOSP||MC|20260601||ORU^R03|M2|P|2.5\rOBR|1|||X";

  assert.throws(
    () => parseHl7OruR01(adt),
    (err) => err instanceof Hl7ParseError && err.code === "UNSUPPORTED_MESSAGE_TYPE",
  );
  assert.throws(
    () => parseHl7OruR01(oruR03),
    (err) => err instanceof Hl7ParseError && err.code === "UNSUPPORTED_MESSAGE_TYPE",
  );
});

test("11. enforces DoS bounds on payload bytes and segment count", () => {
  const header = "MSH|^~\\&|LIS|LAB||MC|20260601||ORU^R01|M1|P|2.5\rOBR|1|||P";
  const oversized = `${header}\rOBX|1|TX|NOTE^Note^L||${"A".repeat(HL7_DEFAULT_MAX_BYTES + 64)}`;
  assert.throws(
    () => parseHl7OruR01(oversized),
    (err) => err instanceof Hl7ParseError && err.code === "PAYLOAD_TOO_LARGE",
  );

  const tooManySegs = [
    header,
    ...Array.from({ length: HL7_DEFAULT_MAX_SEGMENTS }, (_, i) => `OBX|${i + 1}|NM|T^Test^L||1`),
  ].join("\r");
  assert.throws(
    () => parseHl7OruR01(tooManySegs),
    (err) => err instanceof Hl7ParseError && err.code === "TOO_MANY_SEGMENTS",
  );
});

test("12. never invents LOINC codes; non-LN/LOINC codes never become sourceCode or bypass normalizeLabs", () => {
  const msg = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601||ORU^R01|MSG012|P|2.5",
    "OBR|1|O1|F1|PANEL^Misc^L",
    "OBX|1|NM|99999-9^Completely Custom Marker^99LOCAL||12.5|mg/dL|5-20|N|||F",
    "OBX|2|NM|2089-1^LDL Cholesterol^LN||130|mg/dL|<100|H|||F",
    "OBX|3|NM|BOGUS^LDL Cholesterol^LOINC||110|mg/dL|<100|H|||F",
  ].join("\r");

  const parsed = parseHl7OruR01(msg);
  // 99LOCAL is NOT LN/LOINC, so sourceCode must be undefined.
  assert.equal(parsed.extractedLabs[0].sourceCode, undefined);
  assert.deepEqual(parsed.extractedLabs[1].sourceCode, {
    code: "2089-1",
    system: "LN",
    display: "LDL Cholesterol",
  });
  assert.deepEqual(parsed.extractedLabs[2].sourceCode, {
    code: "BOGUS",
    system: "LOINC",
    display: "LDL Cholesterol",
  });

  // normalizeLabs stays authoritative: unknown marker gets MC-UNMAPPED-*, and
  // BOGUS sourceCode in OBX-3 never leaks into NormalizedLab.loinc.
  const normalized = normalizeLabs(parsed.extractedLabs);
  assert.equal(normalized[0].loinc, undefined);
  assert.ok(normalized[0].localCode?.startsWith("MC-UNMAPPED-"));
  assert.equal(normalized[2].loinc, "2089-1");
  assert.notEqual(normalized[2].loinc, "BOGUS");
});

test("13. excludes cancelled/deleted OBX-11 rows from extractedLabs and enforces OBR-before-OBX", () => {
  const msg = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601||ORU^R01|MSG013|P|2.5",
    "OBR|1|O1|F1|PANEL^Lipid^L",
    "OBX|1|NM|TRIG^Triglycerides^L||140|mg/dL|<150|N|||X",
    "OBX|2|NM|CHOL^Total Cholesterol^L||190|mg/dL|<200|N|||F",
  ].join("\r");

  const parsed = parseHl7OruR01(msg);
  assert.equal(parsed.observations.length, 2);
  assert.equal(parsed.observations[0].resultStatus, "X");
  assert.equal(parsed.extractedLabs.length, 1);
  assert.equal(parsed.extractedLabs[0].test, "Total Cholesterol");

  const orphanObx = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601||ORU^R01|MSG014|P|2.5",
    "OBX|1|NM|CHOL^Total Cholesterol^L||190|mg/dL|<200|N|||F",
  ].join("\r");
  assert.throws(
    () => parseHl7OruR01(orphanObx),
    (err) => err instanceof Hl7ParseError && err.code === "OBX_WITHOUT_OBR",
  );
});

test("14. rejects batch multi-MSH messages and never leaks PID PHI in error messages", () => {
  const phiName = "SECRET_PATIENT_NAME_XYZ";
  const msg = [
    "MSH|^~\\&|LIS|LAB_A||MC|20260601||ORU^R01|MSG015|P|2.5",
    `PID|1||MRN987654||${phiName}||19800101|M`,
    "MSH|^~\\&|LIS|LAB_A||MC|20260601||ORU^R01|MSG016|P|2.5",
  ].join("\r");

  assert.throws(
    () => parseHl7OruR01(msg),
    (err) => {
      assert.ok(err instanceof Hl7ParseError);
      assert.equal(err.code, "MULTIPLE_MSH");
      assert.equal(err.message.includes(phiName), false);
      assert.equal(err.message.includes("MRN987654"), false);
      return true;
    },
  );
});
