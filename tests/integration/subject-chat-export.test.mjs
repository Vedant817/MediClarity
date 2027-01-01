// F01 joins (Stage 4): records-chat evidence reads and the account
// export are subject-scoped deny-by-default. Chat reads bind to
// the resolved subject owner; export is owner-only (read grants
// never include export, per the permission matrix).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_ce_owner";
const CAREGIVER = "user_ce_caregiver";
const STRANGER = "user_ce_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let Appointment;
let Conversation;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_ce");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
  ({ default: Conversation } = await import("../../src/models/conversation.ts"));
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
    Conversation.init(),
    Medication.init(),
    Appointment.init(),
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

function hba1c(reportId, userId, profileId, value, day) {
  return {
    userId,
    profileId,
    reportId,
    test: "HbA1c",
    canonicalName: "HbA1c",
    value,
    unit: "%",
    ucumUnit: "%",
    refMin: 4,
    refMax: 5.6,
    flag: "normal",
    date: new Date(day),
    source: "ocr",
    original: { test: "HbA1c", value, unit: "%", refMin: 4, refMax: 5.6 },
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
let childLabId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    Appointment.deleteMany({}),
    Conversation.deleteMany({}),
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
    reportDate: new Date("2026-03-02T00:00:00.000Z"),
  });
  childReportId = childReport._id;
  const childLab = await LabResult.create(
    hba1c(childReport._id, OWNER, child._id, 7.1, "2026-03-01T00:00:00.000Z"),
  );
  childLabId = childLab._id;
  await LabResult.create(hba1c(selfReport._id, OWNER, null, 5.4, "2026-03-02T00:00:00.000Z"));

  await Medication.create({
    userId: OWNER,
    name: "OwnerMed",
    source: "manual",
    status: "active",
  });
  await Conversation.create({
    userId: CAREGIVER,
    profileId: childProfileId,
    kind: "records-chat",
    sessionId: "subj-chat",
    messages: [],
  });
  setSession(OWNER);
});

async function ask(userId, body) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/chatbot/chat/route.ts");
  const res = await POST(
    new Request("http://localhost/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function restore(userId, body) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/chatbot/initialize-session/route.ts");
  const res = await POST(
    new Request("http://localhost/api/chatbot/initialize-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function exportAs(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/account/export/route.ts");
  const res = await GET(new Request(`http://localhost/api/account/export${query}`));
  return { status: res.status, body: await res.json() };
}

describe("subject-scoped chat evidence (F01)", () => {
  test("grantee asks about the granted subject: deterministic latest value + evidence only from that subject", async () => {
    const { status, body } = await ask(CAREGIVER, {
      sessionId: "subj-chat",
      userMessage: "what is my latest HbA1c",
      profileId: String(childProfileId),
    });
    assert.equal(status, 200, JSON.stringify(body).slice(0, 300));
    assert.ok(body.reply.includes("7.1"), "child subject's latest HbA1c");
    assert.ok(!body.reply.includes("5.4"), "owner self value never leaks");
    assert.equal(body.subject.viaGrant, true);
    assert.ok(Array.isArray(body.evidence) && body.evidence.length > 0);
    assert.ok(body.evidence.every((e) => String(e.labId) === String(childLabId)));
  });

  test("picker ids intersect the subject catalog; foreign profile denies", async () => {
    const selfReport = await Report.findOne({ userId: OWNER, profileId: null }).lean();
    const picked = await ask(CAREGIVER, {
      sessionId: "subj-chat",
      userMessage: "what is my latest HbA1c",
      profileId: String(childProfileId),
      reportIds: [String(selfReport._id)],
    });
    // Self report is outside the subject catalog, so the picker scope
    // is empty and no self evidence can be produced. The turn either
    // falls through without a model (no deterministic tool result) or
    // answers without the self value — assert no leak either way.
    if (picked.status === 200) {
      assert.ok(
        !(picked.body.evidence ?? []).some(
          (e) => String(e.reportId ?? "") === String(selfReport._id),
        ),
      );
      assert.ok(!String(picked.body.reply).includes("5.4"));
    } else {
      assert.ok(picked.status >= 400, "or the turn fails closed without a provider");
    }

    const denied = await ask(STRANGER, {
      sessionId: "subj-chat",
      userMessage: "what is my latest HbA1c",
      profileId: String(childProfileId),
    });
    assert.equal(denied.status, 404);
    setSession(OWNER);
  });

  test("restore recheck resolves evidence under the same subject only", async () => {
    // Seed the persisted turn directly (AI04 pattern): an assistant
    // message whose evidence points at the child's lab.
    await Conversation.updateOne(
      { sessionId: "subj-chat" },
      {
        $set: {
          messages: [
            { role: "user", content: "latest?", timestamp: new Date() },
            {
              role: "assistant",
              content: "HbA1c 7.1%",
              timestamp: new Date(),
              evidence: [
                {
                  labId: String(childLabId),
                  reportId: String(childReportId),
                  test: "HbA1c",
                  date: "2026-03-01",
                  printedValue: "7.1",
                  printedUnit: "%",
                  corrected: false,
                  page: null,
                },
              ],
            },
          ],
        },
      },
    );
    const withSubject = await restore(CAREGIVER, {
      sessionId: "subj-chat",
      profileId: String(childProfileId),
    });
    assert.equal(withSubject.status, 200);
    // at(-1): the mapped assistant turn (same pattern as the AI04 suite).
    const assistant = withSubject.body.messages.at(-1);
    assert.ok(
      assistant?.evidence?.some((e) => String(e.labId) === String(childLabId)),
      JSON.stringify(withSubject.body).slice(0, 400),
    );

    // F01 thread binding landed after this test was written: resuming
    // a child-bound thread under self scope is now an opaque 404 at
    // the thread level (stronger than per-evidence dropping).
    const without = await restore(CAREGIVER, { sessionId: "subj-chat" });
    assert.equal(without.status, 404);
    setSession(OWNER);
  });
});

describe("subject-scoped export (F01)", () => {
  test("owner exports one subject's bundle with account sections excluded and disclosed", async () => {
    const { status, body } = await exportAs(OWNER, `?profile=${childProfileId}`);
    assert.equal(status, 200);
    assert.deepEqual(
      body.reports.map((r) => String(r._id)),
      [String(childReportId)],
    );
    assert.deepEqual(
      body.labs.map((l) => l.value),
      [7.1],
    );
    assert.deepEqual(body.medications, []);
    assert.deepEqual(body.auditLog, []);
    assert.equal(body.subscription, null);
    // Medications/appointments are profile-scoped (seeded OwnerMed is
    // self, so the child bundle's section is empty by filter, not by
    // exclusion); account sections stay excluded + disclosed.
    assert.ok(!body.manifest.excludedSections.includes("medications"));
    assert.ok(body.manifest.excludedSections.includes("auditLog"));
    assert.equal(body.manifest.subject.profileId, String(childProfileId));
    assert.equal(body.manifest.subject.isSelf, false);
  });

  test("grantee export is denied (owner-only action); stranger profile denies; flag off is legacy", async () => {
    const denied = await exportAs(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, "EXPORT_OWNER_ONLY");
    assert.equal((await exportAs(CAREGIVER, `?summary=1&profile=${childProfileId}`)).status, 403);
    assert.equal((await exportAs(STRANGER, `?profile=${childProfileId}`)).status, 404);

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await exportAs(OWNER, `?profile=${childProfileId}`);
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.reports.length, 2, "flag off: full legacy bundle");
    assert.equal(legacy.body.manifest.subject, null);
    process.env.FEATURE_FAMILY_VAULT = "true";
  });
});
