// F01 invitations (Stage 4): single-use expiring tokens via a
// local delivery sink (nothing is sent anywhere; the token is
// returned once to the inviting owner). Acceptance mints a read
// grant; expiry/revocation/reuse deny opaquely.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_inv_owner";
const CAREGIVER = "user_inv_caregiver";
const STRANGER = "user_inv_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let SubjectInvitation;
let AuditLog;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_invites");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: SubjectInvitation } = await import("../../src/models/subjectInvitation.ts"));
  ({ default: AuditLog } = await import("../../src/models/auditLog.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    SubjectInvitation.init(),
    AuditLog.init(),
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
    SubjectInvitation.deleteMany({}),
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
    profileId: child._id,
    fileUrl: "https://example.invalid/child.pdf",
    summary: "child",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  await LabResult.create({
    userId: OWNER,
    profileId: child._id,
    reportId: report._id,
    test: "HbA1c",
    canonicalName: "HbA1c",
    value: 7.1,
    unit: "%",
    ucumUnit: "%",
    refMin: 4,
    refMax: 5.6,
    flag: "normal",
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: "HbA1c", value: 7.1, unit: "%" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  });
  setSession(OWNER);
});

async function createInvite(userId, body) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/subjects/[profileId]/invitations/route.ts");
  const res = await POST(
    new Request("http://localhost/api/subjects/x/invitations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ profileId: String(childProfileId) }) },
  );
  return { status: res.status, body: await res.json() };
}

function goodInvite(overrides = {}) {
  return {
    access: "read",
    invitedEmail: "caregiver@example.test",
    authorityEvidence: { kind: "guardian-authority", reference: "guardian-note-1" },
    ...overrides,
  };
}

async function accept(userId, token) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/subjects/invitations/accept/route.ts");
  const res = await POST(
    new Request("http://localhost/api/subjects/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function labsAs(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/labs/route.ts");
  const res = await GET(new Request(`http://localhost/api/labs${query}`));
  return { status: res.status, body: await res.json() };
}

describe("subject invitations (F01)", () => {
  test("flag off: creation is feature-disabled", async () => {
    delete process.env.FEATURE_FAMILY_VAULT;
    const created = await createInvite(OWNER, goodInvite());
    assert.equal(created.status, 404);
    assert.equal(created.body.feature, "familyVault");
    process.env.FEATURE_FAMILY_VAULT = "true";
  });

  test("mint stores only the token hash; acceptance mints a working read grant; reuse denies", async () => {
    const created = await createInvite(OWNER, goodInvite());
    assert.equal(created.status, 201);
    const { token } = created.body;
    assert.equal(typeof token, "string");
    assert.equal(created.body.delivery.sink, "local");

    const stored = await SubjectInvitation.findById(created.body.invitation.id).lean();
    assert.equal(stored.tokenHash, createHash("sha256").update(token).digest("hex"));
    assert.ok(!JSON.stringify(stored).includes(token), "plaintext token is never stored");

    assert.equal(
      (await labsAs(CAREGIVER, `?profile=${childProfileId}`)).status,
      404,
      "no access before accept",
    );

    const accepted = await accept(CAREGIVER, token);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body).slice(0, 300));
    assert.equal(accepted.body.invitation.status, "accepted");
    assert.equal(accepted.body.grant.status, "active");
    assert.equal(accepted.body.grant.authorityEvidence.kind, "guardian-authority");

    const read = await labsAs(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.subject.viaGrant, true);
    assert.deepEqual(
      read.body.labs.map((l) => l.value),
      [7.1],
    );

    const reuse = await accept(CAREGIVER, token);
    assert.equal(reuse.status, 404);
    assert.equal(reuse.body.code, "INVITATION_INVALID");
    assert.equal((await accept(STRANGER, token)).status, 404, "consumed token denies everyone");
    setSession(OWNER);
  });

  test("owner cannot accept own invitation; grantee cannot mint; list never leaks token material", async () => {
    const created = await createInvite(OWNER, goodInvite());
    assert.equal((await accept(OWNER, created.body.token)).status, 400);

    const minted = await createInvite(CAREGIVER, goodInvite());
    assert.equal(minted.status, 404, "non-owners cannot mint invitations");

    setSession(OWNER);
    const { GET } = await import("../../src/app/api/subjects/[profileId]/invitations/route.ts");
    const res = await GET(new Request("http://localhost/api/subjects/x/invitations"), {
      params: Promise.resolve({ profileId: String(childProfileId) }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.invitations.length, 1);
    assert.ok(!("tokenHash" in body.invitations[0]));
    assert.ok(!JSON.stringify(body).includes(created.body.token));
  });

  test("expired and revoked invitations deny; revoke is owner-only and idempotent", async () => {
    const expiring = await createInvite(OWNER, goodInvite());
    await SubjectInvitation.updateOne(
      { _id: expiring.body.invitation.id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    assert.equal((await accept(CAREGIVER, expiring.body.token)).status, 404);

    const revocable = await createInvite(OWNER, goodInvite());
    const { POST: revoke } =
      await import("../../src/app/api/subjects/[profileId]/invitations/[invitationId]/revoke/route.ts");
    const attempt = async (userId) => {
      setSession(userId);
      const res = await revoke(
        new Request("http://localhost/api/subjects/x/invitations/y/revoke", { method: "POST" }),
        {
          params: Promise.resolve({
            profileId: String(childProfileId),
            invitationId: revocable.body.invitation.id,
          }),
        },
      );
      return { status: res.status, body: await res.json() };
    };
    assert.equal((await attempt(CAREGIVER)).status, 404, "grantee cannot revoke");
    const revoked = await attempt(OWNER);
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.invitation.status, "revoked");
    assert.equal((await attempt(OWNER)).status, 200, "revoke idempotent");
    assert.equal((await accept(CAREGIVER, revocable.body.token)).status, 404);
    setSession(OWNER);
  });

  test("validation: past/over-long expiry and missing evidence reject; audit trail records lifecycle", async () => {
    assert.equal(
      (
        await createInvite(
          OWNER,
          goodInvite({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await createInvite(
          OWNER,
          goodInvite({ expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }),
        )
      ).body.code,
      "EXPIRY_TOO_LONG",
    );
    const noEvidence = goodInvite();
    delete noEvidence.authorityEvidence;
    assert.equal((await createInvite(OWNER, noEvidence)).status, 400);
    assert.equal(await SubjectInvitation.countDocuments({}), 0);

    const created = await createInvite(OWNER, goodInvite());
    await accept(CAREGIVER, created.body.token);
    const actions = (await AuditLog.find({ scope: OWNER }).sort({ seq: 1 }).lean()).map(
      (a) => a.action,
    );
    assert.ok(actions.includes("subject_invitation_created"));
    assert.ok(actions.includes("subject_invitation_accepted"));
    assert.ok(actions.includes("subject_grant_created"));
    setSession(OWNER);
  });
});
