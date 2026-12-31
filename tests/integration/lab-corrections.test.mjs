// Goal 5/7 extraction trust: lab-value corrections.
// Owner can correct value/unit (re-normalized server-side from PRINTED
// fields; ranges never client-settable), history is append-only,
// cross-user and unauthenticated writes are refused.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_correct_alice";
const BOB = "user_correct_bob";

let mongod;
let connectDB;
let Report, LabResult, LabCorrection;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_corrections");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: LabCorrection } = await import("../../src/models/labCorrection.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    LabCorrection.deleteMany({}),
  ]);
});

async function seed() {
  const report = await Report.create({
    userId: ALICE,
    fileUrl: "https://example.invalid/report.pdf",
    summary: "s",
    ocr: "Hemoglobin 12.3 g/dL (13.0 - 17.0)",
  });
  const lab = await LabResult.create({
    userId: ALICE,
    reportId: report._id,
    test: "Hemoglobin (Hb)",
    canonicalName: "Hemoglobin",
    value: 12.3,
    unit: "g/dL",
    refMin: 13.0,
    refMax: 17.0,
    flag: "low",
    original: { test: "Hemoglobin (Hb)", value: 12.3, unit: "g/dL", refMin: 13.0, refMax: 17.0 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v1",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "none",
    },
  });
  return { report, lab };
}

function invoke(handler, { method, reportId, labId, body } = {}) {
  return handler(
    new Request(`http://localhost/api/reports/${reportId}/labs/${labId}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
    { params: Promise.resolve({ id: reportId, labId }) },
  );
}

describe("lab corrections", () => {
  test("history outage after saving returns success and the next read confirms once", async (t) => {
    const { report, lab } = await seed();
    const args = { reportId: String(report._id), labId: String(lab._id) };
    const { GET, PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    t.mock.method(
      LabCorrection,
      "updateOne",
      async () => {
        throw new Error("synthetic outage");
      },
      { times: 1 },
    );
    const response = await invoke(PATCH, { ...args, method: "PATCH", body: { value: 14 } });
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.equal(saved.lab.value, 14);
    assert.equal(saved.correction.state, "pending");
    const history = await (await invoke(GET, { ...args, method: "GET" })).json();
    assert.equal(history.corrections.length, 1);
    assert.equal(history.corrections[0].state, "committed");
  });
  test("unit echo with different case is not a rebase: range and flag survive (wave-2 retest)", async () => {
    // Converted glucose stored canonically (mmol/L); clients echo the unit
    // as displayed from conversion provenance ("mg/dl"), which must match
    // the printed "mg/dL" case-insensitively — a strict !== read it as a
    // unit change and silently dropped the printed range + flag.
    const report = await Report.create({
      userId: ALICE,
      fileUrl: "https://example.invalid/glucose.pdf",
      summary: "s",
      ocr: "Glucose 95 mg/dL (70-99)",
    });
    const lab = await LabResult.create({
      userId: ALICE,
      reportId: report._id,
      test: "Glucose",
      canonicalName: "Glucose",
      value: 5.2725,
      unit: "mmol/L",
      ucumUnit: "mmol/L",
      canonicalValue: 5.2725,
      refMin: 3.885,
      refMax: 5.4945,
      flag: "normal",
      date: new Date("2026-12-15"),
      source: "ocr",
      original: { test: "Glucose", value: 95, unit: "mg/dL", refMin: 70, refMax: 99 },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "2026-10-15",
        aliasMatched: true,
        unitConverted: true,
        conversion: "mg/dL to mmol/L",
        conversionFactor: 0.0555,
        loincMapping: "none",
        mappingMethod: "exact_alias",
      },
    });
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    const response = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 96, unit: "mg/dl" },
    });
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.equal(saved.lab.flag, "normal");
    assert.notEqual(saved.lab.refMin, null);
    assert.notEqual(saved.lab.refMax, null);
    assert.ok(Math.abs(saved.lab.value - 96 * saved.lab.normalization.conversionFactor) < 0.01);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.flag, "normal");
    assert.notEqual(stored.refMin, null);
  });
  test("crash recovery publishes only the pending edit actually saved on this lab", async () => {
    const { report, lab } = await seed();
    const args = { method: "GET", reportId: String(report._id), labId: String(lab._id) };
    const { GET, PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const pending = {
      userId: ALICE,
      reportId: report._id,
      labResultId: lab._id,
      state: "pending",
      before: { value: 12.3 },
      after: { value: 14 },
    };
    const abandoned = await LabCorrection.create(pending);
    const applied = await LabCorrection.create(pending);
    await LabResult.updateOne(
      { _id: lab._id },
      { $set: { value: 14, lastCorrectionId: applied._id } },
    );
    setSession(BOB);
    assert.equal((await invoke(GET, args)).status, 404);
    assert.equal(await LabCorrection.countDocuments({ state: "pending" }), 2);
    setSession(ALICE);
    for (let i = 0; i < 2; i++) {
      const data = await (await invoke(GET, args)).json();
      assert.equal(data.corrections.length, 1);
      assert.equal(data.corrections[0]._id, String(applied._id));
      assert.equal(data.corrections[0].state, "committed");
      assert.equal(data.lab.lastCorrectionId, undefined);
    }
    assert.equal((await LabCorrection.findById(abandoned._id)).state, "pending");
    assert.equal(
      (await invoke(PATCH, { ...args, method: "PATCH", body: { value: 15 } })).status,
      200,
    );
    assert.equal((await (await invoke(GET, args)).json()).corrections.length, 2);
  });
  test("owner correction updates value, keeps printed range, records history", async () => {
    const { report, lab } = await seed();
    setSession(ALICE);
    const { PATCH, GET } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 13.1 },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.lab.value, 13.1);

    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.value, 13.1);
    assert.equal(stored.confidence, "corrected");
    assert.equal(stored.refMin, 13.0);
    assert.equal(stored.refMax, 17.0);
    assert.equal(stored.flag, "normal");

    const histRes = await invoke(GET, {
      method: "GET",
      reportId: String(report._id),
      labId: String(lab._id),
    });
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.corrections.length, 1);
    assert.equal(hist.corrections[0].before.value, 12.3);
    assert.equal(hist.corrections[0].after.value, 13.1);
  });

  test("range injection is rejected (strict schema), range unchanged", async () => {
    const { report, lab } = await seed();
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 5, refMin: 0, refMax: 999 },
    });
    assert.equal(res.status, 400);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.refMin, 13.0);
    assert.equal(stored.value, 12.3);
  });

  test("cross-user correction is 404 and does not mutate", async () => {
    const { report, lab } = await seed();
    setSession(BOB);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 99 },
    });
    assert.equal(res.status, 404);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.value, 12.3);
    assert.equal(await LabCorrection.countDocuments({ labResultId: lab._id }), 0);
  });

  test("malformed ids are 404, not 500 (Tech recheck2)", async () => {
    setSession(ALICE);
    const { PATCH, GET } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const patched = await invoke(PATCH, {
      method: "PATCH",
      reportId: "not-an-objectid",
      labId: "also-not-valid",
      body: { value: 1 },
    });
    assert.equal(patched.status, 404);
    const got = await invoke(GET, {
      method: "GET",
      reportId: "not-an-objectid",
      labId: "also-not-valid",
    });
    assert.equal(got.status, 404);
  });

  test("multi-band correction preserves printed band, flag provenance and original (Clinical N8)", async () => {
    const report = await Report.create({
      userId: ALICE,
      fileUrl: "https://example.invalid/banded.pdf",
      summary: "s",
      ocr: "Hemoglobin 14 g/dL",
    });
    const lab = await LabResult.create({
      userId: ALICE,
      reportId: report._id,
      test: "Hemoglobin (Hb)",
      canonicalName: "Hemoglobin",
      value: 14,
      unit: "g/dL",
      refMin: 11.0,
      refMax: 15.5,
      refText: "Child: 11.0 - 15.5; Adult: 13.0 - 17.0",
      refBands: [
        { label: "Child", text: "11.0 - 15.5", min: 11.0, max: 15.5 },
        { label: "Adult", text: "13.0 - 17.0", min: 13.0, max: 17.0 },
      ],
      bandLabel: "Child",
      flag: "normal",
      flagAsPrinted: "normal",
      original: { test: "Hemoglobin (Hb)", value: 14, unit: "g/dL", refMin: 11.0, refMax: 15.5 },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "v1",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "none",
      },
    });
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 16 },
    });
    assert.equal(res.status, 200);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.value, 16);
    assert.equal(stored.bandLabel, "Child");
    assert.equal(stored.flag, "high"); // 16 > printed Child max 15.5
    assert.equal(stored.flagAsPrinted, "normal");
    assert.equal(stored.original.value, 14); // printed snapshot untouched
  });

  test("converted-unit multi-band correction scales restored bounds (Tech delta must-fix)", async () => {
    const report = await Report.create({
      userId: ALICE,
      fileUrl: "https://example.invalid/glucose.pdf",
      summary: "s",
      ocr: "Glucose 100 mg/dL",
    });
    // Ingest-shaped converted row: printed mg/dL, stored mmol/L (x0.0554994).
    const lab = await LabResult.create({
      userId: ALICE,
      reportId: report._id,
      test: "Glucose, Fasting",
      canonicalName: "Glucose",
      value: 5.5499439,
      unit: "mmol/L",
      ucumUnit: "mmol/L",
      refMin: 60 * 0.0554994394556615,
      refMax: 110 * 0.0554994394556615,
      refText: "Child: 60 - 100 mg/dL; Adult: 70 - 110 mg/dL",
      refBands: [
        { label: "Child", text: "60 - 100 mg/dL", min: 60, max: 100 },
        { label: "Adult", text: "70 - 110 mg/dL", min: 70, max: 110 },
      ],
      bandLabel: "Adult",
      flag: "normal",
      original: {
        test: "Glucose, Fasting",
        value: 100,
        unit: "mg/dL",
        refMin: 70,
        refMax: 110,
      },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "2026-10-15",
        aliasMatched: true,
        unitConverted: true,
        conversion: "mg/dl to mmol/L",
        loincMapping: "none",
        mappingMethod: "exact_alias",
      },
    });
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 120, unit: "mg/dL" }, // printed-unit entry, above Adult max 110
    });
    assert.equal(res.status, 200);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.bandLabel, "Adult");
    assert.equal(stored.flag, "high");
    assert.ok(Math.abs(stored.value - 6.6599335) < 0.001, `value ${stored.value}`);
    assert.ok(
      Math.abs(stored.refMax - 110 * 0.0554994394556615) < 0.01,
      `refMax ${stored.refMax} must be scaled to mmol/L, not raw 110`,
    );
    assert.ok(stored.refMax < 10);
  });

  test("correction restores stored band even when normalizer picks a rule-less band (Clinical M3)", async () => {
    const report = await Report.create({
      userId: ALICE,
      fileUrl: "https://example.invalid/mixed-band.pdf",
      summary: "s",
      ocr: "Hemoglobin 14 g/dL",
    });
    const lab = await LabResult.create({
      userId: ALICE,
      reportId: report._id,
      test: "Hemoglobin (Hb)",
      canonicalName: "Hemoglobin",
      value: 14,
      unit: "g/dL",
      refMin: 13.0,
      refMax: 17.0,
      refText: "Adult (18+ years): 13.0 - 17.0; Normal: 11.5 - 15.5",
      refBands: [
        { label: "Adult (18+ years)", text: "13.0 - 17.0", min: 13.0, max: 17.0 },
        { label: "Normal", text: "11.5 - 15.5", min: 11.5, max: 15.5 },
      ],
      bandLabel: "Adult (18+ years)",
      flag: "normal",
      original: { test: "Hemoglobin (Hb)", value: 14, unit: "g/dL", refMin: 13.0, refMax: 17.0 },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "v1",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "none",
      },
    });
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 16 },
    });
    assert.equal(res.status, 200);
    const stored = await LabResult.findById(lab._id).lean();
    // Without the printed age the normalizer alone would select "Normal"
    // (max 15.5 -> high); the STORED Adult band (max 17.0) must win.
    assert.equal(stored.bandLabel, "Adult (18+ years)");
    assert.equal(stored.flag, "normal");
    assert.equal(stored.refMax, 17.0);
  });

  test("partial PATCH keeps the other current field (SysDesign measured bug)", async () => {
    const { report, lab } = await seed();
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const first = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 13.1, unit: "g/dL" },
    });
    assert.equal(first.status, 200);
    // Unit-only correction must NOT revert the value to the printed 12.3.
    const second = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { unit: "g/dl" },
    });
    assert.equal(second.status, 200);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.value, 13.1);
  });

  test("converted row, stored-unit entry without unit field (SysDesign semantics)", async () => {
    const report = await Report.create({
      userId: ALICE,
      fileUrl: "https://example.invalid/glucose-stored.pdf",
      summary: "s",
      ocr: "Glucose 100 mg/dL",
    });
    const F = 0.0554994394556615;
    const lab = await LabResult.create({
      userId: ALICE,
      reportId: report._id,
      test: "Glucose, Fasting",
      canonicalName: "Glucose",
      value: 100 * F,
      unit: "mmol/L",
      ucumUnit: "mmol/L",
      refMin: 70 * F,
      refMax: 110 * F,
      refText: "Child: 60 - 100 mg/dL; Adult: 70 - 110 mg/dL",
      refBands: [
        { label: "Child", text: "60 - 100 mg/dL", min: 60, max: 100 },
        { label: "Adult", text: "70 - 110 mg/dL", min: 70, max: 110 },
      ],
      bandLabel: "Adult",
      flag: "normal",
      original: { test: "Glucose, Fasting", value: 100, unit: "mg/dL", refMin: 70, refMax: 110 },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "2026-10-15",
        aliasMatched: true,
        unitConverted: true,
        conversion: "mg/dl to mmol/L",
        loincMapping: "none",
        mappingMethod: "exact_alias",
      },
    });
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    // No unit field: 6.7 is in the STORED unit (mmol/L), above Adult max.
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 6.7 },
    });
    assert.equal(res.status, 200);
    const stored = await LabResult.findById(lab._id).lean();
    assert.ok(Math.abs(stored.value - 6.7) < 0.001, `value ${stored.value}`);
    assert.equal(stored.bandLabel, "Adult");
    assert.equal(stored.flag, "high");
    assert.ok(stored.refMax < 10, `refMax ${stored.refMax} scaled`);

    // Second correction on the same converted row (Clinical delta MAJOR):
    // the factor must come from the persisted ingest factor, not
    // value/original (which drifted to 6.7/100 after the first edit and
    // would mis-store 6.8 as ~5.63).
    const second = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 6.8 },
    });
    assert.equal(second.status, 200);
    const stored2 = await LabResult.findById(lab._id).lean();
    assert.ok(Math.abs(stored2.value - 6.8) < 0.001, `second value ${stored2.value}`);
    assert.equal(stored2.flag, "high");
    assert.ok(
      Math.abs(stored2.refMax - 110 * 0.0554994394556615) < 0.01,
      `second refMax ${stored2.refMax}`,
    );
  });

  test("optimistic concurrency: stale copy save rejects (F-SU-30)", async () => {
    const { lab } = await seed();
    const copyA = await LabResult.findById(lab._id);
    const copyB = await LabResult.findById(lab._id);
    copyA.value = 13.5;
    await copyA.save();
    copyB.value = 14.5;
    await assert.rejects(copyB.save(), (err) => err.name === "VersionError");
  });

  // C03 (reliability plan §4.4): per-edit operation key + expected
  // version make lost-response retries replay-safe.
  test("C03: same operation key and payload replays without a second revision", async () => {
    const { report, lab } = await seed();
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    const args = { reportId: String(report._id), labId: String(lab._id), method: "PATCH" };
    const body = { value: 14, operationKey: "op-replay-0001" };
    const first = await invoke(PATCH, { ...args, body });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    const versionAfterFirst = firstBody.lab.__v;

    const replay = await invoke(PATCH, { ...args, body });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.replayed, true);
    assert.equal(replayBody.lab.__v, versionAfterFirst, "replay must not bump the revision");
    assert.equal(await LabCorrection.countDocuments({ labResultId: lab._id }), 1);
  });

  test("C03: same operation key with a changed payload conflicts", async () => {
    const { report, lab } = await seed();
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    const args = { reportId: String(report._id), labId: String(lab._id), method: "PATCH" };
    const first = await invoke(PATCH, {
      ...args,
      body: { value: 14, operationKey: "op-replay-0002" },
    });
    assert.equal(first.status, 200);
    const conflict = await invoke(PATCH, {
      ...args,
      body: { value: 15, operationKey: "op-replay-0002" },
    });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "OPERATION_KEY_CONFLICT");
    assert.equal(await LabCorrection.countDocuments({ labResultId: lab._id }), 1);
  });

  test("C03: stale expectedVersion conflicts without mutating", async () => {
    const { report, lab } = await seed();
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    const args = { reportId: String(report._id), labId: String(lab._id), method: "PATCH" };
    const stale = await invoke(PATCH, { ...args, body: { value: 14, expectedVersion: 99 } });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "VERSION_CONFLICT");
    assert.equal(await LabCorrection.countDocuments({ labResultId: lab._id }), 0);
    const stored = await LabResult.findById(lab._id);
    assert.equal(stored.value, 12.3);
  });

  test("C03: matching expectedVersion saves once", async () => {
    const { report, lab } = await seed();
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    const args = { reportId: String(report._id), labId: String(lab._id), method: "PATCH" };
    const res = await invoke(PATCH, {
      ...args,
      body: { value: 14, expectedVersion: lab.__v, operationKey: "op-version-0001" },
    });
    assert.equal(res.status, 200);
    assert.equal((await LabResult.findById(lab._id)).value, 14);
  });

  // C04 (reliability plan §4.4): test rename + append-only revert.
  test("C04: test rename re-derives identity and keeps the printed original", async () => {
    const { report, lab } = await seed();
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { test: "Hemoglobin A1c", operationKey: "op-rename-001" },
    });
    assert.equal(
      res.status,
      200,
      await res
        .clone()
        .text()
        .catch(() => ""),
    );
    const saved = await res.json();
    assert.equal(saved.lab.test, "Hemoglobin A1c");
    assert.equal(
      saved.lab.original.test,
      "Hemoglobin (Hb)",
      "printed snapshot is immutable provenance",
    );
    assert.equal(saved.correction.after.test, "Hemoglobin A1c");
    assert.equal(saved.correction.before.test, "Hemoglobin (Hb)");
    // Ranges are never client-settable through the rename path either.
    assert.equal(saved.lab.refMin, 13.0);
    assert.equal(saved.lab.refMax, 17.0);
  });

  test("C04: revert appends a reversing revision; replay does not duplicate it", async () => {
    const { report, lab } = await seed();
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const { POST } = await import("../../src/app/api/reports/[id]/labs/[labId]/revert/route.ts");
    setSession(ALICE);
    const args = { reportId: String(report._id), labId: String(lab._id) };
    const corrected = await invoke(PATCH, {
      ...args,
      method: "PATCH",
      body: { value: 14, operationKey: "op-revert-base1" },
    });
    assert.equal(corrected.status, 200);
    const correctionId = (await corrected.json()).correction._id;

    const revertBody = { correctionId, operationKey: "op-revert-0001" };
    const reverted = await invoke(POST, { ...args, method: "POST", body: revertBody });
    assert.equal(
      reverted.status,
      200,
      await reverted
        .clone()
        .text()
        .catch(() => ""),
    );
    assert.equal((await LabResult.findById(lab._id)).value, 12.3);
    assert.equal(await LabCorrection.countDocuments({ labResultId: lab._id }), 2);

    const replay = await invoke(POST, { ...args, method: "POST", body: revertBody });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).replayed, true);
    assert.equal(await LabCorrection.countDocuments({ labResultId: lab._id }), 2);
  });

  test("C04: reverting another user's correction is 404", async () => {
    const { report, lab } = await seed();
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const { POST } = await import("../../src/app/api/reports/[id]/labs/[labId]/revert/route.ts");
    const args = { reportId: String(report._id), labId: String(lab._id) };
    setSession(ALICE);
    const corrected = await invoke(PATCH, {
      ...args,
      method: "PATCH",
      body: { value: 14, operationKey: "op-revert-base2" },
    });
    const correctionId = (await corrected.json()).correction._id;
    setSession(BOB);
    const res = await invoke(POST, {
      ...args,
      method: "POST",
      body: { correctionId, operationKey: "op-revert-bob1" },
    });
    assert.equal(res.status, 404);
    assert.equal((await LabResult.findById(lab._id)).value, 14);
  });

  test("unauthenticated correction is 401", async () => {
    const { report, lab } = await seed();
    setSession(null);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 1 },
    });
    assert.equal(res.status, 401);
  });
});
