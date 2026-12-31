// F12 import (Stage 5): FHIR bundles import under the resolved
// subject with identity/revision dedupe against stored rows.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_fi_owner";
const CAREGIVER = "user_fi_caregiver";
const STRANGER = "user_fi_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_fhir_import");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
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
    LabResult.init(),
  ]);
  for (const userId of [OWNER, CAREGIVER]) {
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

let childProfileId;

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
  setSession(OWNER);
});

function obs(id, versionId, code, value, unit) {
  return {
    fullUrl: `urn:uuid:${id}`,
    resource: {
      resourceType: "Observation",
      id,
      meta: { versionId },
      status: "final",
      code: { text: code },
      valueQuantity: { value, unit, system: "http://unitsofmeasure.org", code: unit },
      effectiveDateTime: "2026-03-01T09:00:00Z",
      referenceRange: [{ low: { value: 70, unit }, high: { value: 99, unit } }],
    },
  };
}

function bundle(entries) {
  return JSON.stringify({ resourceType: "Bundle", type: "collection", entry: entries });
}

async function importAs(userId, payload, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/imports/fhir/route.ts");
  const res = await POST(
    new Request(`http://localhost/api/imports/fhir${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    }),
  );
  return { status: res.status, body: await res.json() };
}

const baseBundle = () =>
  bundle([obs("obs-1", "1", "Glucose", 100, "mg/dL"), obs("obs-2", "1", "HbA1c", 7.1, "%")]);

describe("FHIR import subject binding (F12)", () => {
  test("flag off disables import", async () => {
    delete process.env.FEATURE_FAMILY_VAULT;
    assert.equal((await importAs(OWNER, baseBundle())).status, 404);
    process.env.FEATURE_FAMILY_VAULT = "true";
  });

  test("owner imports into the child subject; values land only there", async () => {
    const res = await importAs(OWNER, baseBundle(), `?profile=${childProfileId}`);
    assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 300));
    assert.equal(res.body.imported, 2);

    const labs = await LabResult.find({ fhirSourceIdentity: { $exists: true } }).lean();
    assert.equal(labs.length, 2);
    assert.ok(labs.every((l) => String(l.profileId) === String(childProfileId)));
    assert.ok(labs.every((l) => l.userId === OWNER));
    const report = await Report.findById(res.body.reportId).lean();
    assert.equal(String(report.profileId), String(childProfileId));
    assert.match(report.summary, /Imported FHIR bundle/);
  });

  test("re-import dedupes by identity+revision; a higher revision imports as a distinct row", async () => {
    assert.equal((await importAs(OWNER, baseBundle(), `?profile=${childProfileId}`)).status, 201);

    const again = await importAs(OWNER, baseBundle(), `?profile=${childProfileId}`);
    assert.equal(again.status, 200);
    assert.equal(again.body.imported, 0);
    assert.equal(again.body.skippedDuplicates.length, 2);
    assert.equal(await Report.countDocuments({}), 1, "no duplicate report on re-import");

    const revised = bundle([obs("obs-1", "2", "Glucose", 120, "mg/dL")]);
    const rev = await importAs(OWNER, revised, `?profile=${childProfileId}`);
    assert.equal(rev.body.imported, 1);
    const rows = await LabResult.find({ fhirSourceIdentity: "res:urn:uuid:obs-1" }).lean();
    assert.equal(rows.length, 2, "revision 1 and 2 coexist as distinct rows");
    assert.deepEqual(rows.map((r) => r.fhirSourceRevision).sort(), ["1", "2"]);
  });

  test("grantee and stranger imports are denied; self import works without profile", async () => {
    assert.equal(
      (await importAs(CAREGIVER, baseBundle(), `?profile=${childProfileId}`)).status,
      404,
    );
    assert.equal(
      (await importAs(STRANGER, baseBundle(), `?profile=${childProfileId}`)).status,
      404,
    );

    const selfImport = await importAs(OWNER, baseBundle());
    assert.equal(selfImport.status, 201);
    const labs = await LabResult.find({ fhirSourceIdentity: { $exists: true } }).lean();
    assert.ok(
      labs.every((l) => l.profileId === null),
      "self import stores null profile (legacy self)",
    );
    setSession(OWNER);
  });
});
