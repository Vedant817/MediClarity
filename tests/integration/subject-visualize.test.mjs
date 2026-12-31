// A01+F01: the visualize route is subject-scoped and gates
// sub-region selection through evidence resolution (negated
// findings never pin a sub-region).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_viz_owner";
const CAREGIVER = "user_viz_caregiver";
const STRANGER = "user_viz_stranger";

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
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_viz");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  await connectDB();
  await Promise.all([Organization.init(), Membership.init(), Profile.init(), SubjectGrant.init()]);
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

function lab(reportId, userId, profileId, canonicalName, value, flag = "high") {
  return {
    userId,
    profileId,
    reportId,
    test: canonicalName,
    canonicalName,
    value,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    refMin: 1,
    refMax: 100,
    flag,
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: canonicalName, value, unit: "mg/dL" },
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
let negatedReportId;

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
  // Right-kidney mesh is local-review-only (pending): enable the
  // localhost review gate so sub-region selection is observable.
  process.env.FEATURE_LOCAL_ATLAS_REVIEW = "true";
  process.env.NODE_ENV = "development";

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

  const affirmed = await Report.create({
    userId: OWNER,
    profileId: child._id,
    fileUrl: "https://example.invalid/child.pdf",
    summary: "s",
    ocr: "The right kidney cortex shows reduced perfusion on the current study. Creatinine is raised.",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const negated = await Report.create({
    userId: OWNER,
    profileId: child._id,
    fileUrl: "https://example.invalid/child2.pdf",
    summary: "s",
    ocr: "No definite abnormality is seen in the right kidney cortex. Creatinine remains raised.",
    reportDate: new Date("2026-03-02T00:00:00.000Z"),
  });
  childReportId = affirmed._id;
  negatedReportId = negated._id;
  await LabResult.insertMany([
    lab(affirmed._id, OWNER, child._id, "Creatinine", 1.4),
    lab(negated._id, OWNER, child._id, "Creatinine", 1.3),
  ]);
  setSession(OWNER);
});

async function visualize(userId, reportId, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/visualize/route.ts");
  const res = await POST(
    new Request(`http://localhost/api/visualize${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "localhost" },
      body: JSON.stringify({ reportId: String(reportId) }),
    }),
  );
  return { status: res.status, body: await res.json() };
}

describe("subject-scoped visualize with evidence gating (A01+F01)", () => {
  test("affirmed current evidence selects the sub-region for owner and grantee", async () => {
    const owned = await visualize(OWNER, childReportId, `?profile=${childProfileId}`);
    assert.equal(owned.status, 200, JSON.stringify(owned.body).slice(0, 300));
    const kidney = owned.body.visualizations.find(
      (v) => v.organId === "right-kidney" || v.organId === "kidney",
    );
    assert.ok(kidney, "kidney suggestion present");
    assert.equal(kidney.selectionMode, "subregion");
    assert.equal(kidney.subRegion, "right-kidney-cortex");

    const granted = await visualize(CAREGIVER, childReportId, `?profile=${childProfileId}`);
    assert.equal(granted.status, 200);
    assert.equal(granted.body.visualizations[0].selectionMode, "subregion");
    setSession(OWNER);
  });

  test("negated evidence never pins a sub-region", async () => {
    const res = await visualize(OWNER, negatedReportId, `?profile=${childProfileId}`);
    assert.equal(res.status, 200);
    for (const viz of res.body.visualizations) {
      if (viz.organId === "right-kidney" || viz.organId === "kidney") {
        assert.equal(viz.subRegion, null, "negated cortex must not select a sub-region");
        assert.ok(["text", "overview", "organ"].includes(viz.selectionMode));
      }
    }
  });

  test("subject mismatches deny opaquely", async () => {
    assert.equal(
      (await visualize(OWNER, childReportId)).status,
      404,
      "no profile param = self scope",
    );
    assert.equal((await visualize(CAREGIVER, childReportId)).status, 404);
    assert.equal(
      (await visualize(STRANGER, childReportId, `?profile=${childProfileId}`)).status,
      404,
    );
    setSession(OWNER);
  });
});
