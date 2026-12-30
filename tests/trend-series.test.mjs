// P6 T6.3 -- series building, IST dates, the delta copy and the bundles.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildSeries,
  bundleRows,
  CHRONIC_BUNDLES,
  dayInTimeZone,
  deltaFor,
  seriesKeyOf,
} from "../src/lib/trend-series.ts";

let nextId = 0;
function lab(overrides = {}) {
  nextId += 1;
  const value = overrides.value ?? 7.1;
  const unit = overrides.unit ?? "%";
  return {
    id: `lab-${nextId}`,
    canonicalName: "HbA1c",
    test: "HbA1c",
    value,
    unit,
    ucumUnit: unit,
    refMin: 4,
    refMax: 5.6,
    original: { value, unit, refMin: 4, refMax: 5.6 },
    flag: "high",
    date: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("series separate on unit mismatch", () => {
  const series = buildSeries([
    lab({ unit: "mg/dL", ucumUnit: "mg/dL", canonicalName: "Glucose" }),
    lab({ unit: "mmol/L", ucumUnit: "mmol/L", canonicalName: "Glucose" }),
  ]);
  assert.equal(series.length, 2);
  for (const item of series) assert.equal(new Set(item.points.map((p) => p.unit)).size, 1);
});

test("glucose variants with the same name and unit never share a series", () => {
  const fasting = lab({
    canonicalName: "Glucose",
    test: "Fasting Blood Sugar",
    localCode: "MC-GLU-F",
  });
  const postMeal = lab({
    canonicalName: "Glucose",
    test: "Postprandial Blood Sugar",
    localCode: "MC-GLU-PP",
  });
  assert.notEqual(seriesKeyOf(fasting), seriesKeyOf(postMeal));
  const series = buildSeries([fasting, postMeal]);
  assert.equal(series.length, 2);
  assert.equal(new Set(series.map((item) => item.label)).size, 2);

  // Without a code the printed name is the only identity: still separate.
  const uncodedFasting = lab({ canonicalName: "Glucose", test: "Fasting Blood Sugar" });
  const uncodedPostMeal = lab({ canonicalName: "Glucose", test: "Postprandial Blood Sugar" });
  assert.notEqual(seriesKeyOf(uncodedFasting), seriesKeyOf(uncodedPostMeal));
  assert.equal(buildSeries([uncodedFasting, uncodedPostMeal]).length, 2);
});

test("points are ordered by report date, oldest first, not by upload date", () => {
  // The older report is uploaded last: an upload-date sort would invert this.
  const older = lab({ date: "2026-03-01T00:00:00.000Z", uploadedAt: "2026-07-01T00:00:00.000Z" });
  const newer = lab({ date: "2026-06-01T00:00:00.000Z", uploadedAt: "2026-06-01T00:00:00.000Z" });
  const series = buildSeries([newer, older]);
  assert.equal(series.length, 1);
  assert.deepEqual(
    series[0].points.map((point) => point.date),
    [older.date, newer.date],
  );
});

test("a same-day pair stays deterministic", () => {
  const first = lab({ date: "2026-01-01T04:00:00.000Z", uploadedAt: "2026-01-02T00:00:00.000Z" });
  const second = lab({ date: "2026-01-01T04:00:00.000Z", uploadedAt: "2026-01-03T00:00:00.000Z" });
  const series = buildSeries([second, first]);
  assert.deepEqual(
    series[0].points.map((point) => point.id),
    [first.id, second.id],
  );
});

test("dates are date-only in Asia/Kolkata", () => {
  // 20:00 UTC is already the next day in IST (UTC+5:30).
  assert.equal(dayInTimeZone("2026-01-01T20:00:00.000Z"), "2026-01-02");
  assert.equal(dayInTimeZone("2026-01-01T18:00:00.000Z"), "2026-01-01");
  assert.equal(dayInTimeZone("2026-01-01T18:29:59.000Z"), "2026-01-01");
  // A date-only report date keeps its day.
  assert.equal(dayInTimeZone("2026-01-02T00:00:00.000Z"), "2026-01-02");
  assert.equal(dayInTimeZone("not a date"), "");

  // The fixed-offset fast path must agree with Intl for every instant: IST
  // has no DST, and this pins that assumption instead of trusting it.
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const reference = (date) => {
    const parts = formatter.formatToParts(date);
    const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  };
  const start = Date.UTC(2020, 0, 1);
  for (let index = 0; index < 500; index += 1) {
    const date = new Date(start + index * 7919 * 60_000);
    assert.equal(dayInTimeZone(date), reference(date), date.toISOString());
  }
});

test("delta copy is directional only, with the printed range", () => {
  const previous = lab({ value: 7.9, date: "2026-01-01T00:00:00.000Z" });
  const latest = lab({
    value: 7.1,
    date: "2026-06-01T00:00:00.000Z",
    original: { value: 7.1, unit: "%", refMin: 4, refMax: 5.6 },
  });
  const delta = deltaFor(buildSeries([latest, previous])[0]);
  assert.ok(delta);
  assert.equal(delta.direction, "lower");
  assert.equal(
    delta.headline,
    "Since last test: HbA1c 7.9% → 7.1% (−0.8 points), lower than last time.",
  );
  assert.equal(delta.range, "outside");
  assert.equal(delta.rangeCopy, "7.1% is outside the range printed by your lab (4–5.6%).");
});

test("within, outside and no printed range are the only range states", () => {
  const within = deltaFor(
    buildSeries([
      lab({ value: 4.5, date: "2026-01-01T00:00:00.000Z" }),
      lab({ value: 5, date: "2026-06-01T00:00:00.000Z" }),
    ])[0],
  );
  assert.equal(within?.range, "within");
  assert.match(within.rangeCopy, /within the range printed by your lab/);

  const noRange = deltaFor(
    buildSeries([
      lab({ refMin: null, refMax: null, original: { value: 5, unit: "%" }, value: 5 }),
      lab({
        refMin: null,
        refMax: null,
        original: { value: 5.5, unit: "%" },
        value: 5.5,
        date: "2026-06-01T00:00:00.000Z",
      }),
    ])[0],
  );
  assert.equal(noRange?.range, "no_range_printed");
  assert.equal(noRange.rangeCopy, "Your lab printed no range for this result.");
});

test("a single point has no delta, and an unchanged value says so", () => {
  assert.equal(deltaFor(buildSeries([lab()])[0]), null);
  const unchanged = deltaFor(
    buildSeries([
      lab({ value: 5, date: "2026-01-01T00:00:00.000Z" }),
      lab({ value: 5, date: "2026-06-01T00:00:00.000Z" }),
    ])[0],
  );
  assert.equal(unchanged?.direction, "unchanged");
  assert.match(unchanged.headline, /\(no change\), unchanged since last time\./);
});

test("delta never mixes a printed value with a stored one", () => {
  const mixed = deltaFor(
    buildSeries([
      lab({
        value: 5,
        unit: "mmol/L",
        ucumUnit: "mmol/L",
        original: { value: 90, unit: "mg/dL" },
        date: "2026-01-01T00:00:00.000Z",
      }),
      lab({
        value: 5.3,
        unit: "mmol/L",
        ucumUnit: "mmol/L",
        // Same printed unit as the first point, so a printed-axis delta
        // would happily compare 90 and 95 across a stored-unit change.
        original: { value: 95, unit: "mg/dL" },
        date: "2026-06-01T00:00:00.000Z",
      }),
    ])[0],
  );
  assert.ok(mixed);
  // The stored axis is the one the range and the flag use: 5 -> 5.3 mmol/L.
  assert.equal(mixed.unit, "mmol/L");
  assert.equal(mixed.from, "5 mmol/L");
  assert.equal(mixed.to, "5.3 mmol/L");
});

test("a stored range still counts when the original bounds are absent", () => {
  const delta = deltaFor(
    buildSeries([
      lab({ value: 4.8, date: "2026-01-01T00:00:00.000Z" }),
      lab({
        value: 7.1,
        date: "2026-06-01T00:00:00.000Z",
        original: { value: 7.1, unit: "%" },
        refMin: 4,
        refMax: 5.6,
        referenceRangeSource: "lab_provided",
      }),
    ])[0],
  );
  assert.ok(delta);
  assert.equal(delta.range, "outside");
});

test("a row the lab printed no range for never shows stray bounds", () => {
  const delta = deltaFor(
    buildSeries([
      lab({ value: 4.8, date: "2026-01-01T00:00:00.000Z" }),
      lab({
        value: 5,
        date: "2026-06-01T00:00:00.000Z",
        refMin: 4,
        refMax: 5.6,
        referenceRangeSource: "not_provided",
      }),
    ])[0],
  );
  assert.equal(delta?.range, "no_range_printed");
  assert.equal(delta.rangeCopy, "Your lab printed no range for this result.");
});

test("every bundle resolves real analytes and reports absent ones honestly", () => {
  const labs = [
    lab({ canonicalName: "HbA1c" }),
    lab({ canonicalName: "Glucose", test: "Fasting Blood Sugar", localCode: "MC-GLU-F" }),
    lab({ canonicalName: "Glucose", test: "Postprandial Blood Sugar", localCode: "MC-GLU-PP" }),
    lab({ canonicalName: "TSH", test: "TSH", unit: "uIU/mL", ucumUnit: "mIU/L" }),
    lab({ canonicalName: "Creatinine", test: "Creatinine", unit: "mg/dL", ucumUnit: "mg/dL" }),
    lab({ canonicalName: "Blood Urea Nitrogen", test: "BUN", unit: "mg/dL", ucumUnit: "mg/dL" }),
    lab({ canonicalName: "Vitamin B12", test: "Vitamin B12", unit: "pg/mL", ucumUnit: "pg/mL" }),
  ];
  const diabetes = bundleRows("diabetes", labs);
  assert.deepEqual(
    diabetes.map((row) => [row.label, Boolean(row.series)]),
    [
      ["HbA1c", true],
      ["Glucose, fasting", true],
      ["Glucose, post meal", true],
    ],
  );
  // Fasting and post-meal resolve to different series, not one mixed series.
  assert.notEqual(diabetes[1].series?.key, diabetes[2].series?.key);

  const kidney = bundleRows("kidney", labs);
  assert.deepEqual(
    kidney.map((row) => [row.label, Boolean(row.series)]),
    [
      ["Creatinine", true],
      ["eGFR", false],
      ["Urea / BUN", true],
    ],
  );

  const vitamins = bundleRows("vitamins", labs);
  assert.equal(vitamins[0].series, null); // no Vitamin D yet
  assert.ok(vitamins[1].series);

  // Every bundle is exercised: rows always exist, and only seeded analytes resolve.
  for (const bundle of CHRONIC_BUNDLES) {
    const rows = bundleRows(bundle.id, labs);
    assert.ok(rows.length > 0, bundle.id);
    for (const row of rows) assert.equal(typeof row.label, "string");
  }
  assert.ok(bundleRows("thyroid", labs)[0].series); // TSH is seeded
  assert.equal(
    bundleRows("lipids", labs).every((row) => row.series === null),
    true,
  ); // no lipid is seeded

  // Every bundle is a real, distinct definition.
  assert.equal(new Set(CHRONIC_BUNDLES.map((bundle) => bundle.id)).size, CHRONIC_BUNDLES.length);
  assert.deepEqual(bundleRows("no-such-bundle", labs), []);
});

test("generated copy carries no interpretive or diagnostic language", () => {
  const banned =
    /diagnos|indicat|suggest|concern|worse|worsen|better|improv|deteriorat|abnormal|normal\b|healthy|risk|danger|warn|should|recommend|predict|likely/i;
  const values = [
    [7.9, 7.1],
    [7.1, 7.9],
    [5, 5],
    [90, 5.5],
  ];
  for (const [previous, latest] of values) {
    const delta = deltaFor(
      buildSeries([
        lab({ value: previous, date: "2026-01-01T00:00:00.000Z" }),
        lab({ value: latest, date: "2026-06-01T00:00:00.000Z" }),
      ])[0],
    );
    assert.ok(delta);
    assert.doesNotMatch(delta.headline, banned);
    assert.doesNotMatch(delta.rangeCopy, banned);
  }
  for (const bundle of CHRONIC_BUNDLES) assert.doesNotMatch(bundle.label, banned);
});
