// RELIABILITY_AND_FEATURE_IMPLEMENTATION_PLAN §4.1/§4.3 regressions.
// R05: fasting and post-meal glucose (same name+unit, distinct codes)
// must stay separate series everywhere, including the doctor packet.
// R06: tiny deltas must not render as zero (0.001 → 0.004 showed
// "0" with an increasing direction).
// R07: invalid calendar dates are rejected (2026-02-30 must not roll
// into March); ambiguous locale dates are never guessed; instants
// resolve to one display-zone day (Asia/Kolkata) on every surface.
// R08: subject-mixing containment — different given names flag a
// mismatch even when a surname token is shared; Devanagari names are
// captured and cross-script identity is flagged, never assumed.
import test from "node:test";
import assert from "node:assert/strict";
import { buildSeries, deltaFor } from "../src/lib/trend-series.ts";
import { recentTrends, packetDay } from "../src/lib/doctor-packet.ts";
import { modalExtractedReportDate } from "../src/lib/report-date.ts";
import { normalizeLab } from "../src/lib/labs.ts";
import { extractPrintedPatientName, patientNameMismatch } from "../src/lib/report-signals.ts";

/* ---------------- R06: small-value delta rendering ---------------- */

const point = (value, date, extra = {}) => ({
  id: `id-${date}-${value}`,
  canonicalName: "TSHStreet",
  test: "TSH",
  value,
  unit: "mu/L",
  flag: "normal",
  date,
  ...extra,
});

test("R06: 0.001 → 0.004 shows both values and a +0.003 change", () => {
  const series = buildSeries([point(0.001, "2026-11-01"), point(0.004, "2026-12-01")])[0];
  const delta = deltaFor(series);
  assert.equal(delta.direction, "higher");
  assert.ok(Math.abs(delta.change - 0.003) < 1e-12);
  assert.match(delta.headline, /0\.001/);
  assert.match(delta.headline, /0\.004/);
  assert.match(delta.headline, /\+0\.003/);
});

test("R06: decreases and ordinary values keep working", () => {
  const down = buildSeries([point(0.004, "2026-11-01"), point(0.001, "2026-12-01")])[0];
  const downDelta = deltaFor(down);
  assert.equal(downDelta.direction, "lower");
  assert.match(downDelta.headline, /0\.003/);

  const normal = buildSeries([
    point(13.2, "2026-11-01", { unit: "g/dL" }),
    point(13.7, "2026-12-01", { unit: "g/dL" }),
  ])[0];
  const normalDelta = deltaFor(normal);
  assert.match(normalDelta.headline, /\+0\.5/);
});

/* ---------------- R05: packet trend series identity ---------------- */

const glucoseRow = (test, loinc, value, date) => ({
  test,
  canonicalName: "Glucose",
  value,
  unit: "mg/dL",
  refMin: 70,
  refMax: 99,
  flag: "normal",
  date,
  loinc,
  localCode: null,
  ucumUnit: "mg/dL",
});

test("R05: packet trends keep fasting and post-meal glucose apart (coded rows)", () => {
  const rows = [
    glucoseRow("Glucose, Fasting", "1558-6", 95, "2026-11-01"),
    glucoseRow("Glucose, Fasting", "1558-6", 98, "2026-12-01"),
    glucoseRow("Glucose, Postprandial", "19109-4", 140, "2026-11-01"),
    glucoseRow("Glucose, Postprandial", "19109-4", 135, "2026-12-01"),
  ];
  const trends = recentTrends(rows);
  assert.equal(
    trends.length,
    2,
    `expected 2 separate trends, got ${JSON.stringify(trends.map((t) => t.name))}`,
  );
});

test("R05: packet trends keep fasting/post-meal apart by printed test when uncoded", () => {
  const rows = [
    glucoseRow("Glucose, Fasting", null, 95, "2026-11-01"),
    glucoseRow("Glucose, Fasting", null, 98, "2026-12-01"),
    glucoseRow("Glucose, Postprandial", null, 140, "2026-11-01"),
    glucoseRow("Glucose, Postprandial", null, 135, "2026-12-01"),
  ];
  const trends = recentTrends(rows);
  assert.equal(trends.length, 2);
});

/* ---------------- R07: strict dates, one display zone ---------------- */

test("R07: invalid calendar dates are rejected, never rolled over", () => {
  assert.equal(modalExtractedReportDate([{ reportDate: "2026-02-30" }]), null);
  assert.equal(modalExtractedReportDate([{ reportDate: "2026-02-29" }]), null); // 2026 not a leap year
  assert.equal(modalExtractedReportDate([{ reportDate: "2024-02-29" }]), "2024-02-29");
  assert.equal(packetDay("2026-02-30"), "");
});

test("R07: ambiguous locale dates stay unguessed", () => {
  assert.equal(modalExtractedReportDate([{ reportDate: "02/03/2026" }]), null);
  assert.equal(modalExtractedReportDate([{ reportDate: null }, {}]), null);
});

test("R07: instants resolve to the Asia/Kolkata calendar day everywhere", () => {
  // 2026-12-03T21:00Z is 2026-12-04 02:30 in Asia/Kolkata.
  assert.equal(modalExtractedReportDate([{ reportDate: "2026-12-03T21:00:00Z" }]), "2026-12-04");
  assert.equal(packetDay("2026-12-03T21:00:00Z"), "2026-12-04");
  assert.equal(packetDay("2026-12-01"), "2026-12-01");
});

test("R07: normalizeLab rejects rolled-over dates to the fallback", () => {
  const fallback = new Date("2026-01-15T00:00:00.000Z");
  const bad = normalizeLab(
    { test: "Hemoglobin", value: 13.2, unit: "g/dL", reportDate: "2026-02-30" },
    fallback,
  );
  assert.equal(bad.date.getTime(), fallback.getTime());
  const good = normalizeLab(
    { test: "Hemoglobin", value: 13.2, unit: "g/dL", reportDate: "2026-12-01" },
    fallback,
  );
  assert.equal(good.date.getTime(), Date.UTC(2026, 11, 1));
});

/* ---------------- R08: subject identity containment ---------------- */

test("R08: different given names mismatch even with a shared surname token", () => {
  assert.equal(patientNameMismatch("Asha Example", "Raj Example"), true);
  assert.equal(patientNameMismatch("Rahul Sharma", "Priya Sharma"), true);
  assert.equal(patientNameMismatch("Rahul Kumar", "Vikram Kumar"), true);
  assert.equal(patientNameMismatch("Li Wei", "Li Wang"), false); // same given name
  assert.equal(patientNameMismatch("Rahul Sharma", "Rahul Sharma"), false);
  assert.equal(patientNameMismatch("Suresh Kumar", "Kumar Suresh"), true); // swapped order flags uncertainty
});

test("R08: initials stay conservative (no flag on partial identity)", () => {
  assert.equal(patientNameMismatch("S Kumar", "Suresh Kumar"), false);
  assert.equal(patientNameMismatch(null, "Priya Patel"), false);
  assert.equal(patientNameMismatch("Rahul Sharma", null), false);
});

test("R08: Devanagari printed names are captured and cross-script is flagged", () => {
  assert.equal(extractPrintedPatientName("Patient: आशा उदाहरण\nAge: 30"), "आशा उदाहरण");
  assert.equal(patientNameMismatch("आशा उदाहरण", "आशा उदाहरण"), false);
  assert.equal(patientNameMismatch("आशा उदाहरण", "Asha Example"), true);
});
