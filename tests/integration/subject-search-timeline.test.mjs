// F01 read surfaces (Stage 4): universal search and the health
// timeline are subject-scoped deny-by-default. Kinds without a
// subject binding yet (appointments, medications, reminders) are
// excluded for non-self subjects and disclosed, never guessed.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_st_owner";
const CAREGIVER = "user_st_caregiver";
const STRANGER = "user_st_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let LabCorrection;
let Appointment;
let Medication;
let RetestReminder;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let VisitPreparation;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_st");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: LabCorrection } = await import("../../src/models/labCorrection.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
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
    Appointment.init(),
    Medication.init(),
    RetestReminder.init(),
    LabCorrection.init(),
  ]);
  setSession(OWNER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function labDoc(reportId, profileId, value, canonicalName = "Glucose") {
  return {
    userId: OWNER,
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

let childProfileId;
let childReportId;
let selfReportId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    LabCorrection.deleteMany({}),
    Appointment.deleteMany({}),
    Medication.deleteMany({}),
    RetestReminder.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    VisitPreparation.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  process.env.FEATURE_HEALTH_TIMELINE = "true";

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
    summary: "child",
    ocr: "x",
    sourceLab: "Child Lab",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const selfReport = await Report.create({
    userId: OWNER,
    profileId: null,
    fileUrl: "https://example.invalid/self.pdf",
    summary: "self",
    ocr: "x",
    sourceLab: "Self Lab",
    reportDate: new Date("2026-02-01T00:00:00.000Z"),
  });
  childReportId = childReport._id;
  selfReportId = selfReport._id;

  const childLab = await LabResult.create(labDoc(childReport._id, child._id, 111));
  await LabResult.create(labDoc(selfReport._id, null, 95));
  await LabCorrection.create({
    userId: OWNER,
    labResultId: childLab._id,
    reportId: childReport._id,
    state: "committed",
    before: { value: 111, unit: "mg/dL", test: "Glucose" },
    after: { value: 112, unit: "mg/dL", test: "Glucose" },
    createdAt: new Date("2026-03-02T00:00:00.000Z"),
  });

  await Appointment.collection.insertOne({
    patientId: OWNER,
    providerId: "provider-1",
    appointmentType: "check-up",
    date: "2026-04-15",
    time: "09:00",
    reason: "Owner visit",
    status: "attended",
    createdAt: new Date("2026-04-01T10:00:00.000Z"),
    updatedAt: new Date("2026-04-01T10:00:00.000Z"),
  });
  await Medication.create({
    userId: OWNER,
    name: "OwnerMed",
    source: "manual",
    status: "active",
  });
  await RetestReminder.create({
    userId: OWNER,
    bundleId: "thyroid",
    analytes: ["TSH"],
    intervalMonths: 6,
    analyteState: { TSH: { anchorOverride: "2026-05-01" } },
    updatedAt: new Date("2026-05-01T10:00:00.000Z"),
  });
  await VisitPreparation.create({
    userId: OWNER,
    profileId: child._id,
    title: "Child visit",
    visitDate: "2026-04-01",
    consultationNotes: "Child visit notes.",
    updatedAt: new Date("2026-04-01T13:00:00.000Z"),
  });
  await VisitPreparation.create({
    userId: OWNER,
    profileId: null,
    title: "Self visit",
    visitDate: "2026-04-02",
    consultationNotes: "Self visit notes.",
    updatedAt: new Date("2026-04-02T13:00:00.000Z"),
  });
  setSession(OWNER);
});

async function search(userId, query) {
  setSession(userId);
  const { GET } = await import("../../src/app/api/search/route.ts");
  const res = await GET(new Request(`http://localhost/api/search?${query}`));
  return { status: res.status, body: await res.json() };
}

async function timeline(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/timeline/route.ts");
  const res = await GET(new Request(`http://localhost/api/timeline${query}`));
  return { status: res.status, body: await res.json() };
}

describe("subject-scoped search (F01)", () => {
  test("owner default scope is self; explicit child profile scopes results", async () => {
    const self = await search(OWNER, "q=Glucose");
    assert.deepEqual(
      self.body.labs.map((l) => l.value),
      [95],
    );
    const child = await search(OWNER, `q=Glucose&profile=${childProfileId}`);
    assert.deepEqual(
      child.body.labs.map((l) => l.value),
      [111],
    );
    assert.equal(child.body.subject.isSelf, false);
  });

  test("grantee reads granted subject; no-grant and stranger deny; flag off is legacy", async () => {
    const granted = await search(CAREGIVER, `q=Glucose&profile=${childProfileId}`);
    assert.equal(granted.status, 200);
    assert.equal(granted.body.subject.viaGrant, true);
    assert.deepEqual(
      granted.body.labs.map((l) => l.value),
      [111],
    );

    assert.equal((await search(CAREGIVER, "q=Glucose")).body.coverage.totalMatches, 0);
    const stranger = await search(STRANGER, `q=Glucose&profile=${childProfileId}`);
    assert.equal(stranger.status, 404);
    assert.equal(stranger.body.code, "SUBJECT_NOT_FOUND");

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await search(OWNER, `q=Glucose&profile=${childProfileId}`);
    assert.equal(legacy.body.coverage.totalMatches, 2, "flag off: unscoped legacy search");
    process.env.FEATURE_FAMILY_VAULT = "true";
  });
});

describe("subject-scoped timeline (F01)", () => {
  test("self scope includes account kinds; child scope scopes them by profileId (self-owned rows filtered out)", async () => {
    const self = await timeline(OWNER, "?limit=100");
    const selfKinds = self.body.events.map((e) => e.kind);
    assert.ok(selfKinds.includes("appointment"));
    assert.ok(selfKinds.includes("medication_added"));
    assert.ok(selfKinds.includes("reminder_completed"));
    assert.ok(selfKinds.includes("report"));
    assert.ok(!selfKinds.includes("correction"), "child correction not in self scope");
    assert.deepEqual(self.body.coverage.subjectExcludedKinds, []);

    const child = await timeline(OWNER, `?profile=${childProfileId}&limit=100`);
    const kinds = child.body.events.map((e) => e.kind);
    assert.ok(kinds.includes("correction"));
    assert.ok(kinds.includes("consultation_note"));
    assert.ok(!kinds.includes("appointment"));
    assert.ok(!kinds.includes("medication_added"));
    assert.ok(!kinds.includes("reminder_completed"));
    // Account kinds are now profile-scoped (seeded rows belong to
    // self, so the child feed has none) — no kind-level exclusion.
    assert.deepEqual(child.body.coverage.subjectExcludedKinds, []);
    const reportIds = child.body.events
      .filter((e) => e.kind === "report")
      .map((e) => e.source.reportId);
    assert.deepEqual(reportIds, [String(childReportId)]);
  });

  test("grantee timeline mirrors the granted scope; stranger and flag-off behave", async () => {
    const granted = await timeline(CAREGIVER, `?profile=${childProfileId}&limit=100`);
    assert.equal(granted.status, 200);
    assert.equal(granted.body.subject.viaGrant, true);
    assert.ok(granted.body.events.some((e) => e.kind === "correction"));
    assert.ok(!granted.body.events.some((e) => e.source.reportId === String(selfReportId)));

    assert.equal((await timeline(STRANGER, `?profile=${childProfileId}`)).status, 404);
    assert.equal((await timeline(CAREGIVER, "")).body.coverage.totalEvents, 0);

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await timeline(OWNER, `?profile=${childProfileId}&limit=100`);
    const legacyKinds = legacy.body.events.map((e) => e.kind);
    assert.ok(legacyKinds.includes("appointment"), "flag off: legacy unscoped feed");
    assert.equal(legacy.body.events.filter((e) => e.kind === "report").length, 2);
    process.env.FEATURE_FAMILY_VAULT = "true";
  });
});
