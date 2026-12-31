// F01 subject contract (Stage 4 groundwork): server-resolved,
// deny-by-default profile scoping behind FEATURE_FAMILY_VAULT.
// Flag off = legacy identity (profile parameter ignored). Flag on:
// self via idempotent personal-org ensure, child profile scoping,
// foreign/malformed/nonexistent profile ids are one opaque 404.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const A = "user_subject_a";
const B = "user_subject_b";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let Organization;
let Membership;
let Profile;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_isolation");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    Report.init(),
    LabResult.init(),
  ]);
  for (const userId of [A, B]) {
    await Subscription.create({
      userId,
      plan: "pro",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
    });
  }
  setSession(A);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function labDoc(reportId, userId, profileId, value) {
  return {
    userId,
    profileId,
    reportId,
    test: "Glucose",
    canonicalName: "Glucose",
    value,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    refMin: 70,
    refMax: 100,
    flag: "normal",
    date: new Date("2026-01-05T00:00:00.000Z"),
    source: "ocr",
    original: { test: "Glucose", value, unit: "mg/dL", refMin: 70, refMax: 100 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  };
}

let childProfileId;
let foreignProfileId;
let childLabId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  const { ensureSelfSubject } = await import("../../src/lib/subject.ts");
  const aSelf = await ensureSelfSubject(A);
  const bSelf = await ensureSelfSubject(B);
  foreignProfileId = bSelf.selfProfile._id;

  const child = await Profile.create({
    orgId: aSelf.org._id,
    ownerUserId: A,
    displayName: "Kid",
    relation: "child",
    isMinor: true,
    authorityConfirmedAt: new Date(),
  });
  childProfileId = child._id;

  const reportA = await Report.create({
    userId: A,
    fileUrl: "https://example.invalid/a.pdf",
    summary: "a",
    ocr: "x",
  });
  const reportB = await Report.create({
    userId: B,
    fileUrl: "https://example.invalid/b.pdf",
    summary: "b",
    ocr: "x",
  });
  const childLab = await LabResult.create(labDoc(reportA._id, A, child._id, 111));
  childLabId = childLab._id;
  await LabResult.insertMany([
    labDoc(reportA._id, A, null, 95), // legacy self (null profileId)
    labDoc(reportA._id, A, aSelf.selfProfile._id, 96), // self via profile id
    labDoc(reportB._id, B, bSelf.selfProfile._id, 99), // foreign account
  ]);
});

async function getLabs(query = "") {
  const { GET } = await import("../../src/app/api/labs/route.ts");
  const res = await GET(new Request(`http://localhost/api/labs${query}`));
  return { status: res.status, body: await res.json() };
}

describe("subject contract (F01 pilot)", () => {
  test("flag off: profile parameter ignored, legacy identity returns own (unscoped) labs", async () => {
    delete process.env.FEATURE_FAMILY_VAULT;
    const { status, body } = await getLabs(`?profile=${childProfileId}`);
    assert.equal(status, 200);
    assert.equal(body.subject.vaultEnabled, false);
    const values = body.labs.map((l) => l.value).sort((x, y) => x - y);
    assert.deepEqual(values, [95, 96, 111], "legacy: all of A's labs, never B's 99");
    process.env.FEATURE_FAMILY_VAULT = "true";
  });

  test("flag on: default subject is self (null-profile and self-profile labs, not child's)", async () => {
    const { status, body } = await getLabs("");
    assert.equal(status, 200);
    assert.equal(body.subject.vaultEnabled, true);
    assert.equal(body.subject.isSelf, true);
    assert.ok(body.subject.profileId, "self profile ensured");
    const values = body.labs.map((l) => l.value).sort((x, y) => x - y);
    assert.deepEqual(values, [95, 96]);
  });

  test("flag on: child profile sees only the child's labs", async () => {
    const { status, body } = await getLabs(`?profile=${childProfileId}`);
    assert.equal(status, 200);
    assert.equal(body.subject.isSelf, false);
    assert.deepEqual(
      body.labs.map((l) => l.id),
      [String(childLabId)],
    );
  });

  test("foreign, nonexistent, and malformed profile ids are one opaque 404", async () => {
    for (const bad of [String(foreignProfileId), "nope", String(new mongoose.Types.ObjectId())]) {
      const { status, body } = await getLabs(`?profile=${bad}`);
      assert.equal(status, 404, bad);
      assert.equal(body.code, "SUBJECT_NOT_FOUND");
      assert.ok(!("labs" in body));
    }
    setSession(B);
    const asB = await getLabs(`?profile=${childProfileId}`);
    assert.equal(asB.status, 404, "B cannot resolve A's child profile");
    setSession(A);
  });

  test("self ensure is idempotent across requests", async () => {
    await getLabs("");
    await getLabs("?profile=self");
    assert.equal(await Organization.countDocuments({ personalForUserId: A }), 1);
    assert.equal(await Membership.countDocuments({ userId: A, role: "owner" }), 1);
    assert.equal(await Profile.countDocuments({ ownerUserId: A, relation: "self" }), 1);
  });

  test("resolveSubject: flag on throws opaque error for foreign ids, flag off never throws", async () => {
    const { resolveSubject, SubjectAccessError } = await import("../../src/lib/subject.ts");
    process.env.FEATURE_FAMILY_VAULT = "true";
    await assert.rejects(() => resolveSubject(A, String(foreignProfileId)), SubjectAccessError);
    await assert.rejects(() => resolveSubject(A, "garbage"), SubjectAccessError);

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await resolveSubject(A, "garbage");
    assert.equal(legacy.vaultEnabled, false);
    assert.equal(legacy.subjectProfileId, null);
    process.env.FEATURE_FAMILY_VAULT = "true";
  });

  test("ingest with a foreign profileId is rejected before processing (flag on)", async () => {
    process.env.FEATURE_FAMILY_VAULT = "true";
    const { POST } = await import("../../src/app/api/reports/ingest/route.ts");
    const attempt = async (profileId) => {
      const form = new FormData();
      form.set("file", new File(["%PDF-fake"], "r.pdf", { type: "application/pdf" }));
      form.set("profileId", profileId);
      return POST(
        new Request("http://localhost/api/reports/ingest", { method: "POST", body: form }),
      );
    };
    const foreign = await attempt(String(foreignProfileId));
    assert.equal(foreign.status, 404);
    assert.equal((await foreign.json()).code, "SUBJECT_NOT_FOUND");

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await attempt(String(foreignProfileId));
    assert.notEqual(
      legacy.status,
      404,
      "flag off keeps legacy behaviour (fails later, not on subject)",
    );
    assert.notEqual(
      (
        await legacy
          .clone()
          .json()
          .catch(() => ({}))
      ).code,
      "SUBJECT_NOT_FOUND",
    );
    process.env.FEATURE_FAMILY_VAULT = "true";
  });
});
