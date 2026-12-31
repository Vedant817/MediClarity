// F01 read joins (Stage 4): report detail and visit packet-data are
// subject-scoped deny-by-default. Owners must explicitly select a
// non-self profile; grantees read only under an active grant;
// mixed-subject packet selections exclude foreign-subject reports.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_join_owner";
const CAREGIVER = "user_join_caregiver";
const STRANGER = "user_join_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let VisitPreparation;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_joins");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: VisitPreparation } = await import("../../src/models/visitPreparation.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    VisitPreparation.init(),
    Report.init(),
    LabResult.init(),
  ]);
  setSession(OWNER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function labDoc(reportId, userId, profileId, value, canonicalName = "Glucose") {
  return {
    userId,
    profileId,
    reportId,
    test: canonicalName,
    canonicalName,
    value,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    refMin: 70,
    refMax: 100,
    flag: "normal",
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: canonicalName, value, unit: "mg/dL", refMin: 70, refMax: 100 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  };
}

let childReportId;
let selfReportId;
let childDraftId;
let selfDraftId;
let mixedDraftId;
let childProfileId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    VisitPreparation.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  process.env.FEATURE_VISIT_PREPARATION = "true";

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

  const childReport = await Report.create({
    userId: OWNER,
    profileId: child._id,
    fileUrl: "https://example.invalid/child.pdf",
    summary: "child summary",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const selfReport = await Report.create({
    userId: OWNER,
    profileId: null,
    fileUrl: "https://example.invalid/self.pdf",
    summary: "self summary",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  childReportId = childReport._id;
  selfReportId = selfReport._id;
  await LabResult.insertMany([
    labDoc(childReport._id, OWNER, child._id, 111, "ChildGlucose"),
    labDoc(selfReport._id, OWNER, null, 95, "SelfGlucose"),
  ]);

  const mkDraft = (profileId, reportIds) =>
    VisitPreparation.create({
      userId: OWNER,
      profileId,
      title: "Visit",
      reportIds,
      questions: [{ id: "q1", text: "Packet question?", discussed: false }],
      status: "draft",
    });
  childDraftId = (await mkDraft(child._id, [childReport._id]))._id;
  selfDraftId = (await mkDraft(null, [selfReport._id]))._id;
  mixedDraftId = (await mkDraft(child._id, [childReport._id, selfReport._id]))._id;
  setSession(OWNER);
});

async function getReportDetail(userId, reportId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/reports/[id]/route.ts");
  const res = await GET(new Request(`http://localhost/api/reports/x${query}`), {
    params: Promise.resolve({ id: String(reportId) }),
  });
  return { status: res.status, body: await res.json() };
}

async function packetData(userId, draftId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/visit-preparations/[id]/packet-data/route.ts");
  const res = await GET(
    new Request(`http://localhost/api/visit-preparations/x/packet-data${query}`),
    {
      params: Promise.resolve({ id: String(draftId) }),
    },
  );
  return { status: res.status, body: await res.json() };
}

describe("subject-scoped read joins (F01)", () => {
  test("report detail: owner must select the child profile explicitly", async () => {
    assert.equal(
      (await getReportDetail(OWNER, childReportId)).status,
      404,
      "no profile param = self scope",
    );
    const scoped = await getReportDetail(OWNER, childReportId, `?profile=${childProfileId}`);
    assert.equal(scoped.status, 200);
    assert.equal(scoped.body.report.labs[0].value, 111);
    assert.equal(
      (await getReportDetail(OWNER, selfReportId, `?profile=${childProfileId}`)).status,
      404,
      "self report is not visible under the child subject",
    );
    const selfView = await getReportDetail(OWNER, selfReportId);
    assert.equal(selfView.status, 200);
    assert.equal(selfView.body.report.labs[0].value, 95);
  });

  test("report detail: grantee reads granted subject only; stranger denied; flag off is legacy", async () => {
    const granted = await getReportDetail(CAREGIVER, childReportId, `?profile=${childProfileId}`);
    assert.equal(granted.status, 200);
    assert.equal(granted.body.report.labs[0].value, 111);
    assert.equal(
      (await getReportDetail(CAREGIVER, selfReportId, `?profile=${childProfileId}`)).status,
      404,
    );
    assert.equal((await getReportDetail(CAREGIVER, childReportId)).status, 404);
    assert.equal(
      (await getReportDetail(STRANGER, childReportId, `?profile=${childProfileId}`)).status,
      404,
    );

    delete process.env.FEATURE_FAMILY_VAULT;
    assert.equal(
      (await getReportDetail(CAREGIVER, childReportId, `?profile=${childProfileId}`)).status,
      404,
      "flag off: legacy identity, grant ignored",
    );
    assert.equal(
      (await getReportDetail(OWNER, childReportId)).status,
      200,
      "flag off: owner legacy access",
    );
    process.env.FEATURE_FAMILY_VAULT = "true";
  });

  test("report DELETE: grantee write denied even with active grant; owner self-delete still works", async () => {
    const { DELETE } = await import("../../src/app/api/reports/[id]/route.ts");
    const attemptDelete = async (userId, reportId, query = "") => {
      setSession(userId);
      const res = await DELETE(
        new Request(`http://localhost/api/reports/x${query}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirm: "DELETE" }),
        }),
        { params: Promise.resolve({ id: String(reportId) }) },
      );
      return res.status;
    };

    assert.equal(
      await attemptDelete(CAREGIVER, childReportId, `?profile=${childProfileId}`),
      404,
      "read grant never authorizes deletion",
    );
    const intact = await Report.findById(childReportId).lean();
    assert.ok(intact && !intact.deletedAt, "child report untouched");

    assert.equal(await attemptDelete(OWNER, selfReportId), 200);
    assert.equal(await Report.countDocuments({ _id: selfReportId, deletedAt: null }), 0);
    setSession(OWNER);
  });

  test("packet-data: subject-scoped drafts; grantee read-only; mixed selections exclude foreign-subject reports", async () => {
    const own = await packetData(OWNER, childDraftId, `?profile=${childProfileId}`);
    assert.equal(own.status, 200);
    assert.deepEqual(own.body.questions, ["Packet question?"]);
    assert.equal(own.body.packet.labs.length, 1);
    assert.equal(own.body.packet.labs[0].value, 111);

    assert.equal(
      (await packetData(OWNER, childDraftId)).status,
      404,
      "child draft under self scope denied",
    );
    assert.equal((await packetData(OWNER, selfDraftId, `?profile=${childProfileId}`)).status, 404);

    const granted = await packetData(CAREGIVER, childDraftId, `?profile=${childProfileId}`);
    assert.equal(granted.status, 200);
    assert.equal(granted.body.subject.viaGrant, true);
    assert.equal(
      (await packetData(CAREGIVER, selfDraftId, `?profile=${childProfileId}`)).status,
      404,
    );
    assert.equal(
      (await packetData(STRANGER, childDraftId, `?profile=${childProfileId}`)).status,
      404,
    );

    const mixed = await packetData(OWNER, mixedDraftId, `?profile=${childProfileId}`);
    assert.equal(mixed.status, 200);
    assert.deepEqual(mixed.body.excludedReportIds, [String(selfReportId)]);
    assert.ok(
      mixed.body.packet.labs.every((l) => l.value === 111),
      "self-subject labs never enter the child packet",
    );
    setSession(OWNER);
  });

  test("visit draft creation binds the resolved subject and rejects cross-subject selections", async () => {
    const { POST } = await import("../../src/app/api/visit-preparations/route.ts");
    const attempt = async (userId, body) => {
      setSession(userId);
      const res = await POST(
        new Request("http://localhost/api/visit-preparations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      return { status: res.status, body: await res.json() };
    };

    const ok = await attempt(OWNER, {
      title: "Child visit",
      profileId: String(childProfileId),
      reportIds: [String(childReportId)],
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.visitPreparation.profileId, String(childProfileId));

    const mixed = await attempt(OWNER, {
      title: "Mixed",
      profileId: String(childProfileId),
      reportIds: [String(childReportId), String(selfReportId)],
    });
    assert.equal(mixed.status, 400);
    assert.equal(mixed.body.code, "SELECTION_INVALID");

    const granteeWrite = await attempt(CAREGIVER, {
      title: "Grantee draft",
      profileId: String(childProfileId),
      reportIds: [String(childReportId)],
    });
    assert.equal(granteeWrite.status, 404, "grantees cannot create drafts for granted subjects");
    setSession(OWNER);
  });
});
