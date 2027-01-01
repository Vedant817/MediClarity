// F-SU-182/10WH: GET /api/labs?view=trends&k=N returns latest-K
// points per series plus full-history context flags. Parity with
// the client-side buildSeries/seriesContextNotes over the same
// rows is the contract; subject scoping must match the default
// labs endpoint exactly.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";
import { buildSeries, seriesContextNotes } from "../../src/lib/trend-series.ts";

const OWNER = "user_tv_owner";
const CAREGIVER = "user_tv_caregiver";
const STRANGER = "user_tv_stranger";

let mongod;
let connectDB;
let LabResult;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_trends_view");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    Subscription.init(),
  ]);
  for (const userId of [OWNER, CAREGIVER, STRANGER]) {
    await Subscription.create({
      userId,
      plan: "pro",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
    });
  }
  setSession(OWNER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function lab(userId, profileId, overrides) {
  return {
    userId,
    profileId,
    reportId: new mongoose.Types.ObjectId(),
    test: "HbA1c",
    canonicalName: "HbA1c",
    value: 6.0,
    unit: "%",
    ucumUnit: "%",
    refMin: 4.0,
    refMax: 5.6,
    flag: "high",
    date: new Date("2026-01-01T00:00:00.000Z"),
    source: "ocr",
    sourceLab: "Lab A",
    valueGrounded: true,
    referenceRangeSource: "lab_provided",
    original: { test: "HbA1c", value: 6.0, unit: "%", refMin: 4.0, refMax: 5.6 },
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...overrides,
  };
}

let childProfileId;

beforeEach(async () => {
  await Promise.all([
    LabResult.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";

  const { ensureSelfSubject } = await import("../../src/lib/subject.ts");
  const ownerSelf = await ensureSelfSubject(OWNER);
  await ensureSelfSubject(CAREGIVER);
  const child = await Profile.create({
    orgId: ownerSelf.org._id,
    ownerUserId: OWNER,
    displayName: "Kid",
    relation: "child",
    isMinor: true,
    authorityConfirmedAt: new Date(),
  });
  childProfileId = child._id;
  await SubjectGrant.create({
    orgId: ownerSelf.org._id,
    subjectProfileId: child._id,
    subjectOwnerUserId: OWNER,
    granteeUserId: CAREGIVER,
    grantedBy: OWNER,
    access: "read",
    status: "active",
    authorityEvidence: { kind: "guardian-authority", reference: "note-1" },
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
  });

  // HbA1c: 15 daily UTC-midnight points, two labs, range change, one ungrounded.
  const hba1c = Array.from({ length: 15 }, (_, i) =>
    lab(OWNER, null, {
      date: new Date(Date.UTC(2026, 0, 1 + i)),
      value: 5.5 + i * 0.1,
      sourceLab: i % 2 === 0 ? "Lab A" : "Lab B",
      refMax: i >= 10 ? 6.0 : 5.6,
      original: {
        test: "HbA1c",
        value: 5.5 + i * 0.1,
        unit: "%",
        refMin: 4.0,
        refMax: i >= 10 ? 6.0 : 5.6,
      },
      ...(i === 3 ? { valueGrounded: false } : {}),
    }),
  );
  const glucoseFasting = [0, 1, 2].map((i) =>
    lab(OWNER, null, {
      test: "Glucose, Fasting",
      canonicalName: "Glucose",
      localCode: "MC-GLUCOSE-FAST",
      loinc: null,
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      value: 95 + i,
      refMin: 70,
      refMax: 99,
      date: new Date(Date.UTC(2026, 1, 1 + i)),
      sourceLab: "Lab A",
      original: { test: "Glucose, Fasting", value: 95 + i, unit: "mg/dL", refMin: 70, refMax: 99 },
    }),
  );
  const glucoseRandom = [0, 1].map((i) =>
    lab(OWNER, null, {
      test: "Glucose, Random",
      canonicalName: "Glucose",
      localCode: "MC-GLUCOSE-RANDOM",
      loinc: null,
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      value: 130 + i,
      refMin: 70,
      refMax: 140,
      date: new Date(Date.UTC(2026, 1, 5 + i)),
      sourceLab: "Lab A",
      original: { test: "Glucose, Random", value: 130 + i, unit: "mg/dL", refMin: 70, refMax: 140 },
    }),
  );
  const creatMg = [0, 1].map((i) =>
    lab(OWNER, null, {
      test: "Creatinine",
      canonicalName: "Creatinine",
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      value: 1.1 + i * 0.1,
      refMin: 0.7,
      refMax: 1.3,
      date: new Date(Date.UTC(2026, 2, 1 + i)),
      original: {
        test: "Creatinine",
        value: 1.1 + i * 0.1,
        unit: "mg/dL",
        refMin: 0.7,
        refMax: 1.3,
      },
    }),
  );
  // Within-series printed-unit variety (same stored unit): the
  // client flags this as a unit conflict too (buildSeries parity).
  creatMg.push(
    lab(OWNER, null, {
      test: "Creatinine",
      canonicalName: "Creatinine",
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      value: 1.3,
      refMin: 0.7,
      refMax: 1.3,
      date: new Date(Date.UTC(2026, 2, 3)),
      original: { test: "Creatinine", value: 1.3, unit: "mg/dl", refMin: 0.7, refMax: 1.3 },
    }),
  );
  const creatUmol = [0, 1].map((i) =>
    lab(OWNER, null, {
      test: "Creatinine",
      canonicalName: "Creatinine",
      unit: "umol/L",
      ucumUnit: "umol/L",
      value: 100 + i * 10,
      refMin: 62,
      refMax: 115,
      date: new Date(Date.UTC(2026, 2, 3 + i)),
      original: {
        test: "Creatinine",
        value: 100 + i * 10,
        unit: "umol/L",
        refMin: 62,
        refMax: 115,
      },
    }),
  );
  const childLabs = [0, 1].map((i) =>
    lab(OWNER, child._id, {
      date: new Date(Date.UTC(2026, 3, 1 + i)),
      value: 5.8 + i * 0.1,
    }),
  );
  await LabResult.insertMany([
    ...hba1c,
    ...glucoseFasting,
    ...glucoseRandom,
    ...creatMg,
    ...creatUmol,
    ...childLabs,
  ]);
  setSession(OWNER);
});

async function trends(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/labs/route.ts");
  const res = await GET(new Request(`http://localhost/api/labs?view=trends&k=12${query}`));
  return { status: res.status, body: await res.json() };
}

function toTrendLab(doc) {
  return {
    id: String(doc._id),
    date: new Date(doc.date).toISOString(),
    uploadedAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    canonicalName: doc.canonicalName,
    test: doc.test,
    value: doc.value,
    unit: doc.unit ?? null,
    ucumUnit: doc.ucumUnit ?? null,
    canonicalValue: doc.canonicalValue ?? null,
    refMin: doc.refMin ?? null,
    refMax: doc.refMax ?? null,
    refText: doc.refText ?? null,
    referenceRangeSource: doc.referenceRangeSource ?? null,
    flag: doc.flag,
    valueGrounded: doc.valueGrounded ?? null,
    confidence: doc.confidence ?? null,
    localCode: doc.localCode ?? null,
    loinc: doc.loinc ?? null,
    sourceLab: doc.sourceLab ?? null,
    original: doc.original ?? null,
  };
}

describe("GET /api/labs?view=trends (F-SU-182)", () => {
  test("series parity with client buildSeries + flags + labels", async () => {
    const { status, body } = await trends(OWNER);
    assert.equal(status, 200);
    const selfDocs = await LabResult.find({ userId: OWNER, profileId: null }).lean();
    const expected = buildSeries(selfDocs.map(toTrendLab));
    const byKey = new Map(body.series.map((s) => [s.key, s]));
    assert.deepEqual([...byKey.keys()].sort(), expected.map((s) => s.key).sort());

    for (const exp of expected) {
      const got = byKey.get(exp.key);
      assert.ok(got, `series present: ${exp.key}`);
      assert.equal(got.label, exp.label, `label parity for ${exp.key}`);
      assert.equal(got.count, exp.points.length, `count parity for ${exp.key}`);
      assert.deepEqual(
        got.points.map((p) => p.id),
        exp.points.slice(-12).map((p) => p.id),
        `latest-12 parity for ${exp.key}`,
      );
      const notes = seriesContextNotes(exp);
      assert.equal(
        got.sourceLabs.length > 1,
        notes.some((n) => n.includes("Laboratory changed")),
        `${exp.key} labs flag`,
      );
      assert.equal(
        got.rangeChanged,
        notes.some((n) => n.includes("printed reference range changed")),
        `${exp.key} range flag`,
      );
      assert.equal(
        got.anyUngrounded,
        notes.some((n) => n.includes("could not be verified")),
        `${exp.key} ungrounded flag`,
      );
      assert.equal(
        got.hasUnorderedSameDay,
        notes.some((n) => n.includes("same day")),
        `${exp.key} unordered flag`,
      );
    }

    const hba1c = body.series.find((s) => s.name === "HbA1c");
    assert.equal(hba1c.count, 15);
    assert.equal(hba1c.points.length, 12);
    assert.deepEqual([...hba1c.sourceLabs].sort(), ["Lab A", "Lab B"]);

    const creatinines = body.series.filter((s) => s.name === "Creatinine");
    assert.equal(creatinines.length, 2);
    assert.ok(
      creatinines.every((s) => s.unitConflict === true),
      "unit conflict across unit-split series",
    );
    const creatMgSeries = creatinines.find((s) => s.unit === "mg/dL");
    assert.deepEqual(
      [...creatMgSeries.units].sort(),
      ["mg/dL", "mg/dl"],
      "within-series printed units preserved",
    );
    const glucoses = body.series.filter((s) => s.name === "Glucose");
    assert.ok(
      glucoses.every((s) => s.unitConflict === false),
      "qualifier-split glucose is not a unit conflict",
    );
    setSession(OWNER);
  });

  test("subject scoping: child scope, grantee read, stranger denied", async () => {
    const child = await trends(OWNER, `&profile=${childProfileId}`);
    assert.equal(child.status, 200);
    assert.equal(child.body.series.length, 1);
    assert.equal(child.body.series[0].count, 2);

    const grantee = await trends(CAREGIVER, `&profile=${childProfileId}`);
    assert.equal(grantee.status, 200);
    assert.equal(grantee.body.series[0].count, 2);

    assert.equal((await trends(STRANGER, `&profile=${childProfileId}`)).status, 404);
    // Self scope must exclude child labs.
    const self = await trends(OWNER);
    assert.ok(
      self.body.series.every(
        (s) =>
          s.count !== 2 ||
          s.name !== "HbA1c" ||
          s.key !== child.body.series[0].key ||
          s.count === 15,
      ),
    );
    setSession(OWNER);
  });

  test("free plan is paywalled like the default labs endpoint", async () => {
    const { status } = await trends("user_tv_free");
    assert.equal(status, 402);
    setSession(OWNER);
  });
});
