// F12+F01: the owner FHIR export is subject-scoped, and corrected
// values carry the patient-correction mark (never lab-amended).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_fhir_owner";
const CAREGIVER = "user_fhir_caregiver";
const STRANGER = "user_fhir_stranger";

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
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_fhir");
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

function lab(reportId, userId, profileId, canonicalName, value, extra = {}) {
  return {
    userId,
    profileId,
    reportId,
    test: canonicalName,
    canonicalName,
    value,
    canonicalValue: value,
    unit: canonicalName === "HbA1c" ? "%" : "mg/dL",
    ucumUnit: canonicalName === "HbA1c" ? "%" : "mg/dL",
    refMin: 1,
    refMax: 100,
    flag: "normal",
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    sourceLab: "City Diagnostics",
    original: { test: canonicalName, value, unit: "mg/dL" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...extra,
  };
}

let childProfileId;
let childReportId;
let selfReportId;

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
    summary: "self",
    ocr: "x",
    sourceLab: "City Diagnostics",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const childReport = await Report.create({
    userId: OWNER,
    profileId: child._id,
    fileUrl: "https://example.invalid/child.pdf",
    summary: "child",
    ocr: "x",
    sourceLab: "City Diagnostics",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  selfReportId = selfReport._id;
  childReportId = childReport._id;
  await LabResult.insertMany([
    lab(selfReport._id, OWNER, null, "Glucose", 95),
    lab(childReport._id, OWNER, child._id, "Glucose", 111),
    lab(childReport._id, OWNER, child._id, "HbA1c", 7.9, {
      confidence: "corrected",
      original: { test: "HbA1c", value: 7.4, unit: "%" },
    }),
  ]);
  setSession(OWNER);
});

async function fhir(userId, reportId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/reports/[id]/fhir/route.ts");
  const res = await GET(new Request(`http://localhost/api/reports/x/fhir${query}`), {
    params: Promise.resolve({ id: String(reportId) }),
  });
  return { status: res.status, body: await res.json() };
}

describe("subject-scoped FHIR export (F12+F01)", () => {
  test("owner + grantee read the child bundle; corrected observation is marked", async () => {
    const owned = await fhir(OWNER, childReportId, `?profile=${childProfileId}&format=bundle`);
    assert.equal(owned.status, 200);
    const serialized = JSON.stringify(owned.body);
    assert.match(serialized, /patient-correction/);
    assert.match(serialized, /not a lab-issued amendment/);
    assert.match(serialized, /Printed original: 7\.4/);

    const granted = await fhir(CAREGIVER, childReportId, `?profile=${childProfileId}`);
    assert.equal(granted.status, 200);
    const values = granted.body.entry.map((e) => e.resource.valueQuantity?.value);
    assert.ok(values.includes(111) && values.includes(7.9));
    assert.ok(!values.includes(95), "self-subject values never enter the child export");
    setSession(OWNER);
  });

  test("mismatches deny opaquely; flag off is legacy owner access", async () => {
    assert.equal(
      (await fhir(OWNER, childReportId)).status,
      404,
      "child report needs explicit profile",
    );
    assert.equal((await fhir(OWNER, selfReportId, `?profile=${childProfileId}`)).status, 404);
    assert.equal((await fhir(STRANGER, childReportId, `?profile=${childProfileId}`)).status, 404);
    assert.equal((await fhir(CAREGIVER, childReportId)).status, 404);

    delete process.env.FEATURE_FAMILY_VAULT;
    assert.equal((await fhir(OWNER, childReportId)).status, 200, "flag off: legacy owner export");
    process.env.FEATURE_FAMILY_VAULT = "true";
    setSession(OWNER);
  });
});
