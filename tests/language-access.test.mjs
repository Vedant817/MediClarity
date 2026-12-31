// F11 (reliability plan §6): meaning-marker verification for
// Hindi/Hinglish translations, reviewed search synonyms, and
// display-only regional formatting.
import test from "node:test";
import assert from "node:assert/strict";
import {
  formatDisplayDay,
  formatDisplayNumber,
  searchSynonymsFor,
  verifyMeaningMarkers,
} from "../src/lib/language-access.ts";
import { getAnalytesByCanonicalName } from "../src/lib/analyte-table.ts";

test("Hindi translation that drops negation is blocked", () => {
  const source = "This result is not concerning and does not need urgent care.";
  const dropped = "यह परिणाम चिंताजनक है और तत्काल देखभाल की आवश्यकता है।";
  const report = verifyMeaningMarkers(source, dropped, "hi");
  assert.equal(report.ok, false);
  assert.match(report.issues.join(" "), /negation/);
});

test("Hindi translation preserving negation and uncertainty passes", () => {
  const source = "This may not be related to your medicine, but it could change over time.";
  const kept = "यह आपकी दवा से संबंधित नहीं हो सकता, लेकिन यह समय के साथ बदल सकता है।";
  const report = verifyMeaningMarkers(source, kept, "hi");
  assert.equal(report.ok, true);
  assert.equal(report.skipped, false);
});

test("Hinglish translation must keep a negation marker (Roman or English)", () => {
  const source = "Do not stop the medicine without asking.";
  assert.equal(verifyMeaningMarkers(source, "Dawai bina pooche mat roko.", "hinglish").ok, true);
  assert.equal(
    verifyMeaningMarkers(source, "Dawai roko aur doctor ko batao.", "hinglish").ok,
    false,
  );
  // English "not" retained in code-mixed Hinglish also counts.
  assert.equal(
    verifyMeaningMarkers(source, "Medicine not band karo bina doctor se pooche.", "hinglish").ok,
    true,
  );
});

test("uncertainty dropped in Hinglish is blocked; unlexiconed targets are skipped honestly", () => {
  const source = "This could be due to dehydration.";
  assert.equal(
    verifyMeaningMarkers(source, "Yeh dehydration ki wajah se hai.", "hinglish").ok,
    false,
  );
  assert.equal(
    verifyMeaningMarkers(source, "Yeh shayad dehydration ki wajah se ho sakta hai.", "hinglish").ok,
    true,
  );

  const skipped = verifyMeaningMarkers("This is not urgent.", "Ello ei result joruri noy.", "bn");
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true, "no Bengali lexicon yet — reported, not silently passed");

  const plain = verifyMeaningMarkers("Your TSH is 4.2 mIU/L.", "आपका TSH 4.2 mIU/L है।", "hi");
  assert.equal(plain.ok, true, "no markers in source means nothing to lose");
});

test("search synonyms map common phrasing to curated canonical analytes only", () => {
  assert.deepEqual(searchSynonymsFor("sugar"), ["Glucose", "HbA1c"]);
  assert.deepEqual(searchSynonymsFor("Blood Sugar"), ["Glucose", "HbA1c"]);
  assert.ok(searchSynonymsFor("thyroid").includes("TSH"));
  assert.ok(searchSynonymsFor("liver test").includes("ALT"));
  assert.ok(searchSynonymsFor("kidney test").includes("Creatinine"));
  assert.deepEqual(searchSynonymsFor("definitely-not-a-phrase"), []);

  // Every mapped canonical must exist in the curated table.
  for (const names of [
    searchSynonymsFor("thyroid"),
    searchSynonymsFor("sugar"),
    searchSynonymsFor("liver test"),
    searchSynonymsFor("kidney test"),
  ]) {
    for (const name of names) {
      assert.ok(getAnalytesByCanonicalName(name).length > 0, `${name} must exist`);
    }
  }
});

test("regional formatting is display-only: grouping localizes, values do not change", () => {
  assert.equal(formatDisplayNumber(100000, "en-IN"), "1,00,000");
  assert.equal(formatDisplayNumber(4.2, "en-IN"), "4.2");
  assert.equal(Number(formatDisplayNumber(4.2, "hi-IN").replace(/[^\d.]/g, "")), 4.2);
  const day = formatDisplayDay("2026-03-01", "en-IN");
  assert.match(day, /2026/);
  assert.match(day, /Mar|मार्च|03/);
  assert.equal(
    formatDisplayDay("not-a-day"),
    "not-a-day",
    "unreadable input passes through unchanged",
  );
});
