// F01 grants (Stage 4): caregiver read grants with expiry,
// revocation and recorded authority evidence. Deny-by-default:
// no grant, expired grant, revoked grant, foreign actor, and
// grantee write attempts all collapse to the same opaque denial.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_grant_owner";
const CAREGIVER = "user_grant_caregiver";
const STRANGER = "user_grant_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let AuditLog;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_grants");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: AuditLog } = await import("../../src/models/auditLog.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    AuditLog.init(),
    Report.init(),
    LabResult.init(),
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

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    AuditLog.deleteMany({}),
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
  const report = await Report.create({
    userId: OWNER,
    fileUrl: "https://example.invalid/o.pdf",
    summary: "o",
    ocr: "x",
    profileId: child._id,
  });
  await LabResult.insertMany([
    labDoc(report._id, OWNER, child._id, 111),
    labDoc(report._id, OWNER, null, 95),
  ]);
  setSession(OWNER);
});

async function createGrant(body) {
  const { POST } = await import("../../src/app/api/subjects/[profileId]/grants/route.ts");
  const res = await POST(
    new Request("http://localhost/api/subjects/x/grants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ profileId: String(childProfileId) }) },
  );
  return { status: res.status, body: await res.json() };
}

function goodGrant(overrides = {}) {
  return {
    granteeUserId: CAREGIVER,
    access: "read",
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    authorityEvidence: { kind: "guardian-authority", reference: "guardian-note-1" },
    ...overrides,
  };
}

async function getLabsAs(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/labs/route.ts");
  const res = await GET(new Request(`http://localhost/api/labs${query}`));
  return { status: res.status, body: await res.json() };
}

async function revokeAs(userId, grantId) {
  setSession(userId);
  const { POST } =
    await import("../../src/app/api/subjects/[profileId]/grants/[grantId]/revoke/route.ts");
  const res = await POST(
    new Request("http://localhost/api/subjects/x/grants/y/revoke", { method: "POST" }),
    {
      params: Promise.resolve({ profileId: String(childProfileId), grantId: String(grantId) }),
    },
  );
  return { status: res.status, body: await res.json() };
}

describe("subject grants (F01)", () => {
  test("flag off: grant endpoints are feature-disabled", async () => {
    delete process.env.FEATURE_FAMILY_VAULT;
    const created = await createGrant(goodGrant());
    assert.equal(created.status, 404);
    assert.equal(created.body.feature, "familyVault");
    process.env.FEATURE_FAMILY_VAULT = "true";
  });

  test("owner creates a read grant with authority evidence; grantee resolves read-only labs", async () => {
    const created = await createGrant(goodGrant());
    assert.equal(created.status, 201);
    assert.equal(created.body.grant.status, "active");
    assert.equal(created.body.grant.authorityEvidence.kind, "guardian-authority");

    const audit = await AuditLog.findOne({ scope: OWNER, action: "subject_grant_created" }).lean();
    assert.ok(audit, "grant creation is audited");

    const read = await getLabsAs(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.subject.viaGrant, true);
    assert.equal(read.body.subject.access, "read");
    assert.deepEqual(
      read.body.labs.map((l) => l.value),
      [111],
      "grantee sees the child's labs from the owner's account only",
    );

    const selfView = await getLabsAs(CAREGIVER, "");
    assert.deepEqual(
      selfView.body.labs.map((l) => l.value),
      [],
      "grantee's own (empty) self scope is untouched",
    );
    setSession(OWNER);
  });

  test("no grant, stranger, and self-profile without grant all deny opaquely", async () => {
    assert.equal((await getLabsAs(CAREGIVER, `?profile=${childProfileId}`)).status, 404);
    assert.equal((await getLabsAs(STRANGER, `?profile=${childProfileId}`)).status, 404);

    await createGrant(goodGrant());
    // A grant on the child does not open the owner's self profile.
    const { ensureSelfSubject } = await import("../../src/lib/subject.ts");
    const ownerSelf = await ensureSelfSubject(OWNER);
    assert.equal((await getLabsAs(CAREGIVER, `?profile=${ownerSelf.selfProfile._id}`)).status, 404);
    setSession(OWNER);
  });

  test("grantee cannot write, delegate, or revoke", async () => {
    const created = await createGrant(goodGrant());
    const grantId = created.body.grant.id;

    // Delegate attempt (grantee creating a grant on the child profile).
    setSession(CAREGIVER);
    const delegate = await createGrant(goodGrant({ granteeUserId: STRANGER }));
    assert.equal(delegate.status, 404);

    // Revoke attempt by the grantee.
    assert.equal((await revokeAs(CAREGIVER, grantId)).status, 404);

    // Write attempt by the grantee via ingest subject resolution.
    const { POST } = await import("../../src/app/api/reports/ingest/route.ts");
    const form = new FormData();
    form.set("file", new File(["%PDF-fake"], "r.pdf", { type: "application/pdf" }));
    form.set("profileId", String(childProfileId));
    const ingest = await POST(
      new Request("http://localhost/api/reports/ingest", { method: "POST", body: form }),
    );
    assert.equal(ingest.status, 404, "read grants never authorize writes");
    assert.equal((await ingest.json()).code, "SUBJECT_NOT_FOUND");
    setSession(OWNER);
  });

  test("expiry closes access; revocation closes it immediately and idempotently", async () => {
    const created = await createGrant(goodGrant());
    const grantId = created.body.grant.id;
    assert.equal((await getLabsAs(CAREGIVER, `?profile=${childProfileId}`)).status, 200);

    await SubjectGrant.updateOne(
      { _id: grantId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    assert.equal(
      (await getLabsAs(CAREGIVER, `?profile=${childProfileId}`)).status,
      404,
      "expired grant denies",
    );

    setSession(OWNER);
    const second = await createGrant(goodGrant());
    assert.equal(second.status, 201, "re-grant after expiry works");
    const secondId = second.body.grant.id;
    assert.equal((await getLabsAs(CAREGIVER, `?profile=${childProfileId}`)).status, 200);

    const revoked = await revokeAs(OWNER, secondId);
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.grant.status, "revoked");
    assert.equal((await getLabsAs(CAREGIVER, `?profile=${childProfileId}`)).status, 404);

    const again = await revokeAs(OWNER, secondId);
    assert.equal(again.status, 200, "revoke is idempotent");
    assert.equal(again.body.grant.status, "revoked");
  });

  test("supersede: a fresh grant revokes the previous live grant for the pair", async () => {
    const first = await createGrant(goodGrant());
    const second = await createGrant(goodGrant());
    assert.equal(second.status, 201);
    const rows = await SubjectGrant.find({ granteeUserId: CAREGIVER }).lean();
    assert.equal(rows.length, 2);
    const byId = new Map(rows.map((r) => [String(r._id), r]));
    assert.equal(byId.get(first.body.grant.id).status, "revoked");
    assert.equal(byId.get(second.body.grant.id).status, "active");
    assert.equal((await getLabsAs(CAREGIVER, `?profile=${childProfileId}`)).status, 200);
    setSession(OWNER);
  });

  test("validation: self-grant, past expiry, over-long expiry, write access, missing evidence", async () => {
    assert.equal((await createGrant(goodGrant({ granteeUserId: OWNER }))).body.code, "SELF_GRANT");
    assert.equal(
      (await createGrant(goodGrant({ expiresAt: new Date(Date.now() - 1000).toISOString() }))).body
        .code,
      "EXPIRY_INVALID",
    );
    assert.equal(
      (
        await createGrant(
          goodGrant({ expiresAt: new Date(Date.now() + 400 * 86_400_000).toISOString() }),
        )
      ).body.code,
      "EXPIRY_TOO_LONG",
    );
    assert.equal((await createGrant(goodGrant({ access: "write" }))).status, 400);
    const noEvidence = goodGrant();
    delete noEvidence.authorityEvidence;
    assert.equal((await createGrant(noEvidence)).status, 400);
    assert.equal(await SubjectGrant.countDocuments({}), 0, "nothing was created");
  });

  test("accessible list shows owned profiles and granted subjects with expiry", async () => {
    await createGrant(goodGrant());
    setSession(CAREGIVER);
    const { GET } = await import("../../src/app/api/subjects/accessible/route.ts");
    const res = await GET();
    assert.equal(res.status, 200);
    const body = await res.json();
    const granted = body.subjects.find((s) => s.profileId === String(childProfileId));
    assert.ok(granted, "child subject listed for caregiver");
    assert.equal(granted.viaGrant, true);
    assert.equal(granted.access, "read");
    assert.ok(granted.grantExpiresAt);

    setSession(STRANGER);
    const strangerRes = await GET();
    const strangerBody = await strangerRes.json();
    assert.ok(
      !strangerBody.subjects.some((s) => s.profileId === String(childProfileId)),
      "stranger never sees the child subject",
    );
    setSession(OWNER);
  });
});
