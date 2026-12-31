// F01 binding (Stage 4): visit-draft CRUD and chat threads are
// subject-scoped. Drafts resolve deny-by-default (grantee reads,
// owner writes with explicit profile selection); conversation
// threads are bound to one subject at creation and can never be
// resumed or continued under another.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_dt_owner";
const CAREGIVER = "user_dt_caregiver";
const STRANGER = "user_dt_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let VisitPreparation;
let Conversation;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_dt");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: VisitPreparation } = await import("../../src/models/visitPreparation.ts"));
  ({ default: Conversation } = await import("../../src/models/conversation.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    VisitPreparation.init(),
    Conversation.init(),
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
let selfReportId;
let childDraftId;
let selfDraftId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    VisitPreparation.deleteMany({}),
    Conversation.deleteMany({}),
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
    reportDate: new Date("2026-03-02T00:00:00.000Z"),
  });
  childReportId = childReport._id;
  selfReportId = selfReport._id;
  await LabResult.insertMany([
    hba1c(childReport._id, OWNER, child._id, 7.1, "2026-03-01T00:00:00.000Z"),
    hba1c(selfReport._id, OWNER, null, 5.4, "2026-03-02T00:00:00.000Z"),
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

  await Conversation.create({
    userId: CAREGIVER,
    profileId: child._id,
    kind: "records-chat",
    sessionId: "t-child",
    messages: [
      { role: "user", content: "latest?", timestamp: new Date("2026-03-05T10:00:00.000Z") },
      { role: "assistant", content: "HbA1c 7.1%", timestamp: new Date("2026-03-05T10:01:00.000Z") },
    ],
  });
  await Conversation.create({
    userId: CAREGIVER,
    profileId: null,
    kind: "records-chat",
    sessionId: "t-self",
    messages: [{ role: "user", content: "hi?", timestamp: new Date("2026-03-06T10:00:00.000Z") }],
  });
  setSession(OWNER);
});

async function listDrafts(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/visit-preparations/route.ts");
  const res = await GET(new Request(`http://localhost/api/visit-preparations${query}`));
  return { status: res.status, body: await res.json() };
}

async function getDraft(userId, id, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/visit-preparations/[id]/route.ts");
  const res = await GET(new Request(`http://localhost/api/visit-preparations/x${query}`), {
    params: Promise.resolve({ id: String(id) }),
  });
  return { status: res.status, body: await res.json() };
}

async function patchDraft(userId, id, query, body) {
  setSession(userId);
  const { PATCH } = await import("../../src/app/api/visit-preparations/[id]/route.ts");
  const res = await PATCH(
    new Request(`http://localhost/api/visit-preparations/x${query}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

async function deleteDraft(userId, id, query = "") {
  setSession(userId);
  const { DELETE } = await import("../../src/app/api/visit-preparations/[id]/route.ts");
  const res = await DELETE(new Request(`http://localhost/api/visit-preparations/x${query}`), {
    params: Promise.resolve({ id: String(id) }),
  });
  return { status: res.status, body: await res.json() };
}

describe("subject-scoped visit drafts (F01)", () => {
  test("list scopes per subject for owner and grantee", async () => {
    const ownerSelf = await listDrafts(OWNER);
    assert.deepEqual(
      ownerSelf.body.visitPreparations.map((d) => d.id),
      [String(selfDraftId)],
    );

    const ownerChild = await listDrafts(OWNER, `?profile=${childProfileId}`);
    assert.deepEqual(
      ownerChild.body.visitPreparations.map((d) => d.id),
      [String(childDraftId)],
    );

    const grantee = await listDrafts(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(grantee.status, 200);
    assert.equal(grantee.body.subject.viaGrant, true);
    assert.deepEqual(
      grantee.body.visitPreparations.map((d) => d.id),
      [String(childDraftId)],
    );

    assert.equal((await listDrafts(STRANGER, `?profile=${childProfileId}`)).status, 404);
  });

  test("get/patch/delete enforce subject + write rules", async () => {
    assert.equal(
      (await getDraft(OWNER, childDraftId)).status,
      404,
      "owner must select child profile",
    );
    assert.equal((await getDraft(OWNER, childDraftId, `?profile=${childProfileId}`)).status, 200);
    assert.equal(
      (await getDraft(CAREGIVER, childDraftId, `?profile=${childProfileId}`)).status,
      200,
    );
    assert.equal((await getDraft(CAREGIVER, childDraftId)).status, 404);
    assert.equal(
      (await getDraft(CAREGIVER, selfDraftId, `?profile=${childProfileId}`)).status,
      404,
    );

    const granteePatch = await patchDraft(CAREGIVER, childDraftId, `?profile=${childProfileId}`, {
      title: "Nope",
    });
    assert.equal(granteePatch.status, 404, "grantee cannot edit");

    const ownerPatch = await patchDraft(OWNER, childDraftId, `?profile=${childProfileId}`, {
      title: "Child visit updated",
    });
    assert.equal(ownerPatch.status, 200);
    assert.equal(ownerPatch.body.visitPreparation.title, "Child visit updated");

    const mixed = await patchDraft(OWNER, childDraftId, `?profile=${childProfileId}`, {
      reportIds: [String(childReportId), String(selfReportId)],
    });
    assert.equal(mixed.status, 400);
    assert.equal(mixed.body.code, "SELECTION_INVALID");

    assert.equal(
      (await deleteDraft(CAREGIVER, childDraftId, `?profile=${childProfileId}`)).status,
      404,
    );
    assert.ok(
      await VisitPreparation.findById(childDraftId),
      "draft intact after grantee delete attempt",
    );
    assert.equal(
      (await deleteDraft(OWNER, childDraftId, `?profile=${childProfileId}`)).status,
      200,
    );
    assert.equal(await VisitPreparation.findById(childDraftId), null);
    setSession(OWNER);
  });
});

describe("conversation thread binding (F01)", () => {
  async function initSession(userId, body) {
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

  test("init binds new threads to the subject and refuses cross-subject resume", async () => {
    const created = await initSession(CAREGIVER, {
      sessionId: "t-new-child",
      profileId: String(childProfileId),
    });
    assert.equal(created.status, 200);
    const stored = await Conversation.findOne({ sessionId: "t-new-child" }).lean();
    assert.equal(String(stored.profileId), String(childProfileId));

    const resumed = await initSession(CAREGIVER, {
      sessionId: "t-child",
      profileId: String(childProfileId),
    });
    assert.equal(resumed.status, 200);
    assert.ok(resumed.body.messages.length >= 2);

    const wrongSubject = await initSession(CAREGIVER, { sessionId: "t-child" });
    assert.equal(wrongSubject.status, 404, "child-bound thread cannot resume under self");

    const selfResume = await initSession(CAREGIVER, { sessionId: "t-self" });
    assert.equal(selfResume.status, 200);
    setSession(OWNER);
  });

  test("chat continuation enforces the thread binding", async () => {
    const ok = await ask(CAREGIVER, {
      sessionId: "t-child",
      userMessage: "what is my latest HbA1c",
      profileId: String(childProfileId),
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 300));
    assert.ok(ok.body.reply.includes("7.1"));

    const wrong = await ask(CAREGIVER, {
      sessionId: "t-child",
      userMessage: "what is my latest HbA1c",
    });
    assert.equal(wrong.status, 404);
    assert.equal(wrong.body.error, "Conversation not found");
    setSession(OWNER);
  });

  test("session recovery surfaces only the resolved subject's threads", async () => {
    setSession(CAREGIVER);
    const { GET } = await import("../../src/app/api/chatbot/session/route.ts");
    const child = await GET(
      new Request(`http://localhost/api/chatbot/session?profile=${childProfileId}`),
    );
    assert.equal((await child.json()).sessionId, "t-child");

    const self = await GET(new Request("http://localhost/api/chatbot/session"));
    assert.equal((await self.json()).sessionId, "t-self");

    const denied = await GET(
      new Request(`http://localhost/api/chatbot/session?profile=${new mongoose.Types.ObjectId()}`),
    );
    assert.equal((await denied.json()).sessionId, null);
    setSession(OWNER);
  });
});
