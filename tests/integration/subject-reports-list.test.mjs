// F01 read joins (Stage 4): reports list, lab point-to-source, the
// original-file route, and lab correction reads/writes are all
// subject-scoped deny-by-default (grantee reads; writes owner-only).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_rl_owner";
const CAREGIVER = "user_rl_caregiver";
const STRANGER = "user_rl_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_rl");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  await connectDB();
  await Promise.all([Organization.init(), Membership.init(), Profile.init(), SubjectGrant.init()]);
  setSession(OWNER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function glucose(reportId, userId, profileId, value) {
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
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "manual",
    original: { test: "Glucose", value, unit: "mg/dL" },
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
let childReportId;
let selfReportId;
let childLabId;
let selfLabId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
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

  const selfReport = await Report.create({
    userId: OWNER,
    profileId: null,
    fileUrl: "https://example.invalid/self.pdf",
    summary: "self summary",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const childReport = await Report.create({
    userId: OWNER,
    profileId: child._id,
    fileUrl: "https://example.invalid/child.pdf",
    summary: "child summary",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  selfReportId = selfReport._id;
  childReportId = childReport._id;
  selfLabId = (await LabResult.create(glucose(selfReport._id, OWNER, null, 95)))._id;
  childLabId = (await LabResult.create(glucose(childReport._id, OWNER, child._id, 111)))._id;
  setSession(OWNER);
});

async function listReports(userId, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
  const res = await POST(new Request(`http://localhost/api/reports/getReports${query}`));
  return { status: res.status, body: await res.json() };
}

async function sourceFor(userId, labId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/labs/[id]/source/route.ts");
  const res = await GET(new Request(`http://localhost/api/labs/x/source${query}`), {
    params: Promise.resolve({ id: String(labId) }),
  });
  return { status: res.status, body: await res.json() };
}

async function fileFor(userId, reportId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/reports/[id]/file/route.ts");
  const res = await GET(new Request(`http://localhost/api/reports/x/file${query}`), {
    params: Promise.resolve({ id: String(reportId) }),
  });
  return res.status;
}

describe("subject-scoped reports list (F01)", () => {
  test("owner self default, explicit child, grantee read, stranger/flag-off behavior", async () => {
    const self = await listReports(OWNER);
    assert.deepEqual(
      self.body.reports.map((r) => String(r._id)),
      [String(selfReportId)],
    );

    const child = await listReports(OWNER, `?profile=${childProfileId}`);
    assert.deepEqual(
      child.body.reports.map((r) => String(r._id)),
      [String(childReportId)],
    );
    assert.equal(child.body.reports[0].profileId, String(childProfileId));
    assert.equal(child.body.subject.isSelf, false);

    const grantee = await listReports(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(grantee.status, 200);
    assert.equal(grantee.body.subject.viaGrant, true);
    assert.deepEqual(
      grantee.body.reports.map((r) => String(r._id)),
      [String(childReportId)],
    );

    assert.equal((await listReports(STRANGER, `?profile=${childProfileId}`)).status, 404);

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await listReports(OWNER, `?profile=${childProfileId}`);
    assert.equal(legacy.body.reports.length, 2, "flag off: legacy unscoped list");
    process.env.FEATURE_FAMILY_VAULT = "true";
  });
});

describe("subject-scoped lab source + file (F01)", () => {
  test("source resolution requires the matching subject", async () => {
    const ok = await sourceFor(CAREGIVER, childLabId, `?profile=${childProfileId}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.value, 111);

    assert.equal((await sourceFor(CAREGIVER, childLabId)).status, 404);
    assert.equal((await sourceFor(OWNER, selfLabId, `?profile=${childProfileId}`)).status, 404);
    assert.equal((await sourceFor(STRANGER, childLabId, `?profile=${childProfileId}`)).status, 404);
    setSession(OWNER);
  });

  test("original file route enforces the same subject boundary", async () => {
    // Allowed subjects pass the guard and fail later at storage fetch
    // (seeded fileUrl is unresolvable) — 404 is reserved for denial.
    assert.equal(await fileFor(CAREGIVER, childReportId), 404, "no profile param = self scope");
    assert.notEqual(
      await fileFor(CAREGIVER, childReportId, `?profile=${childProfileId}`),
      404,
      "granted subject passes the guard (downstream storage may still fail)",
    );
    assert.equal(await fileFor(OWNER, selfReportId, `?profile=${childProfileId}`), 404);
    assert.equal(await fileFor(STRANGER, childReportId, `?profile=${childProfileId}`), 404);
    setSession(OWNER);
  });
});

describe("subject-scoped lab correction reads/writes (F01)", () => {
  test("owner corrects under explicit child scope; grantee reads but cannot write", async () => {
    const { GET, PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const ctx = {
      params: Promise.resolve({ id: String(childReportId), labId: String(childLabId) }),
    };

    setSession(CAREGIVER);
    const granteeRead = await GET(
      new Request(`http://localhost/api/reports/x/labs/y?profile=${childProfileId}`),
      ctx,
    );
    assert.equal(granteeRead.status, 200);

    const granteeWrite = await PATCH(
      new Request(`http://localhost/api/reports/x/labs/y?profile=${childProfileId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: 112, operationKey: "op-grantee-000001" }),
      }),
      ctx,
    );
    assert.equal(granteeWrite.status, 404);
    setSession(OWNER);

    const ownerNoScope = await PATCH(
      new Request("http://localhost/api/reports/x/labs/y", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: 112, operationKey: "op-owner-noscope1" }),
      }),
      ctx,
    );
    assert.equal(ownerNoScope.status, 404, "child lab correction requires explicit child scope");

    const ownerScoped = await PATCH(
      new Request(`http://localhost/api/reports/x/labs/y?profile=${childProfileId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: 112, operationKey: "op-owner-scoped1" }),
      }),
      ctx,
    );
    assert.equal(
      ownerScoped.status,
      200,
      JSON.stringify(await ownerScoped.clone().json()).slice(0, 200),
    );
    const lab = await LabResult.findById(childLabId).lean();
    assert.notEqual(lab.value, 111, "correction applied (stored canonical may be unit-converted)");
  });
});
