// F01 exit test (plan §7): two organizations with similar profile
// names, overlapping dates, one minor, one expired grant, and two
// concurrent chat sessions. Every read surface must partition by
// subject identically, revocation must take effect mid-session on
// every dependent request, and no foreign value may appear in any
// response.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_exit_owner";
const CAREGIVER = "user_exit_caregiver";
const EXPIRED = "user_exit_expired";
const OTHER = "user_exit_other";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let Appointment;
let RetestReminder;
let Subscription;
let VisitPreparation;
let Conversation;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_exit");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: VisitPreparation } = await import("../../src/models/visitPreparation.ts"));
  ({ default: Conversation } = await import("../../src/models/conversation.ts"));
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
    VisitPreparation.init(),
    Conversation.init(),
    Medication.init(),
    Appointment.init(),
    RetestReminder.init(),
  ]);
  for (const userId of [OWNER, CAREGIVER, EXPIRED, OTHER]) {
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

function lab(reportId, userId, profileId, canonicalName, value, day, extra = {}) {
  return {
    userId,
    profileId,
    reportId,
    test: canonicalName,
    canonicalName,
    value,
    unit: canonicalName === "HbA1c" ? "%" : "mg/dL",
    ucumUnit: canonicalName === "HbA1c" ? "%" : "mg/dL",
    refMin: 1,
    refMax: 100,
    flag: "normal",
    date: new Date(day),
    source: "ocr",
    original: { test: canonicalName, value, unit: "x" },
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
let selfReportId;
let childDraftId;
let grantId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    Appointment.deleteMany({}),
    RetestReminder.deleteMany({}),
    VisitPreparation.deleteMany({}),
    Conversation.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  process.env.FEATURE_VISIT_PREPARATION = "true";
  process.env.FEATURE_HEALTH_TIMELINE = "true";
  process.env.FEATURE_HEALTH_TASKS = "true";

  const { ensureSelfSubject } = await import("../../src/lib/subject.ts");
  const ownerSelf = await ensureSelfSubject(OWNER);
  await ensureSelfSubject(CAREGIVER);
  await ensureSelfSubject(EXPIRED);
  await ensureSelfSubject(OTHER);
  const child = await Profile.create({
    orgId: ownerSelf.org._id,
    ownerUserId: OWNER,
    displayName: "Alex Kid",
    relation: "child",
    isMinor: true,
    authorityConfirmedAt: new Date(),
  });
  childProfileId = child._id;

  const grant = await SubjectGrant.create({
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
  grantId = grant._id;
  await SubjectGrant.create({
    orgId: ownerSelf.org._id,
    subjectProfileId: child._id,
    subjectOwnerUserId: OWNER,
    granteeUserId: EXPIRED,
    grantedBy: OWNER,
    access: "read",
    status: "active",
    authorityEvidence: { kind: "guardian-authority", reference: "note-2" },
    expiresAt: new Date(Date.now() - 86_400_000),
  });

  const selfReport = await Report.create({
    userId: OWNER,
    profileId: null,
    fileUrl: "https://example.invalid/self.pdf",
    summary: "self",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const childReport = await Report.create({
    userId: OWNER,
    profileId: child._id,
    fileUrl: "https://example.invalid/child.pdf",
    summary: "child",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const otherReport = await Report.create({
    userId: OTHER,
    profileId: null,
    fileUrl: "https://example.invalid/other.pdf",
    summary: "other",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  selfReportId = selfReport._id;
  await LabResult.insertMany([
    lab(selfReport._id, OWNER, null, "Glucose", 95, "2026-03-01T00:00:00.000Z"),
    lab(childReport._id, OWNER, child._id, "Glucose", 111, "2026-03-01T00:00:00.000Z"),
    lab(otherReport._id, OTHER, null, "Glucose", 77, "2026-03-01T00:00:00.000Z"),
    lab(childReport._id, OWNER, child._id, "HbA1c", 7.1, "2026-03-01T00:00:00.000Z"),
    lab(selfReport._id, OWNER, null, "HbA1c", 5.4, "2026-03-02T00:00:00.000Z"),
    lab(childReport._id, OWNER, child._id, "Ferritin", 40, "2026-03-01T00:00:00.000Z", {
      valueGrounded: false,
    }),
  ]);
  await Medication.insertMany([
    { userId: OWNER, profileId: null, name: "SelfMed", source: "manual", status: "active" },
    { userId: OWNER, profileId: child._id, name: "ChildMed", source: "manual", status: "active" },
  ]);
  await Appointment.collection.insertOne({
    patientId: OWNER,
    profileId: child._id,
    providerId: "dr-exit",
    appointmentType: "check-up",
    date: "2026-04-15",
    time: "09:00",
    reason: "Child visit",
    status: "attended",
    createdAt: new Date("2026-04-01T10:00:00.000Z"),
    updatedAt: new Date("2026-04-01T10:00:00.000Z"),
  });
  await RetestReminder.create({
    userId: OWNER,
    profileId: child._id,
    bundleId: "thyroid",
    analytes: ["TSH"],
    intervalMonths: 6,
    enabled: true,
    analyteState: { TSH: { anchorOverride: "2026-05-01" } },
    updatedAt: new Date("2026-05-01T10:00:00.000Z"),
  });
  childDraftId = (
    await VisitPreparation.create({
      userId: OWNER,
      profileId: child._id,
      title: "Child visit",
      reportIds: [childReport._id],
      questions: [{ id: "q1", text: "Child question?", discussed: false }],
      status: "draft",
    })
  )._id;
  for (const sessionId of ["exit-a", "exit-b"]) {
    await Conversation.create({
      userId: CAREGIVER,
      profileId: child._id,
      kind: "records-chat",
      sessionId,
      messages: [],
    });
  }
  setSession(OWNER);
});

async function call(userId, routePath, query = "") {
  setSession(userId);
  const mod = await import(`../../src/app/api/${routePath}/route.ts`);
  const res = await mod.GET(new Request(`http://localhost/api/${routePath}${query}`));
  return { status: res.status, body: await res.json() };
}

const childQuery = () => `?profile=${childProfileId}`;

describe("F01 exit matrix: cross-surface subject partition", () => {
  test("grantee child scope is identical on labs/search/timeline/tasks/meds/appointments/packet", async () => {
    const labs = await call(CAREGIVER, "labs", childQuery());
    assert.deepEqual(
      labs.body.labs.map((l) => l.value).sort((a, b) => a - b),
      [40, 111, 7.1].sort((a, b) => a - b),
    );

    const search = await call(CAREGIVER, "search", `?q=Glucose&profile=${childProfileId}`);
    assert.equal(search.body.coverage.totalMatches, 1);
    assert.equal(search.body.labs[0].value, 111);

    const timeline = await call(CAREGIVER, "timeline", `${childQuery()}&limit=100`);
    const kinds = timeline.body.events.map((e) => e.kind);
    assert.ok(
      kinds.includes("appointment") &&
        kinds.includes("medication_added") &&
        kinds.includes("reminder_completed"),
    );
    assert.ok(
      timeline.body.events.every((e) => e.source.reportId !== String(selfReportId)),
      "no self-subject events in child timeline",
    );

    const tasks = await call(CAREGIVER, "tasks", `?bucket=all&profile=${childProfileId}`);
    assert.ok(tasks.body.tasks.some((t) => t.kind === "uncertain_row"));
    assert.ok(tasks.body.tasks.every((t) => t.profileId === String(childProfileId)));

    const meds = await call(CAREGIVER, "meds", childQuery());
    assert.deepEqual(
      meds.body.medications.map((m) => m.name),
      ["ChildMed"],
    );

    const appts = await call(CAREGIVER, "appointments", childQuery());
    assert.equal(appts.body.appointments.length, 1);
    assert.equal(String(appts.body.appointments[0].profileId), String(childProfileId));

    setSession(CAREGIVER);
    const { GET: packetGet } =
      await import("../../src/app/api/visit-preparations/[id]/packet-data/route.ts");
    const packetRes = await packetGet(
      new Request(
        `http://localhost/api/visit-preparations/x/packet-data?profile=${childProfileId}`,
      ),
      { params: Promise.resolve({ id: String(childDraftId) }) },
    );
    const packet = await packetRes.json();
    assert.equal(packetRes.status, 200);
    assert.ok(packet.packet.labs.every((l) => l.value !== 95 && l.value !== 5.4));
    setSession(OWNER);
  });

  test("owner self scope never surfaces the child; other org denied despite similar names", async () => {
    const labs = await call(OWNER, "labs", "?test=Glucose");
    assert.deepEqual(
      labs.body.labs.map((l) => l.value),
      [95],
    );
    const other = await call(OTHER, "labs", `?test=Glucose&profile=${childProfileId}`);
    assert.equal(other.status, 404);
    const expired = await call(EXPIRED, "labs", childQuery());
    assert.equal(expired.status, 404, "expired grant denies from the start");
  });

  test("revocation mid-session closes every dependent surface immediately", async () => {
    assert.equal((await call(CAREGIVER, "labs", childQuery())).status, 200);

    setSession(OWNER);
    const { POST: revoke } =
      await import("../../src/app/api/subjects/[profileId]/grants/[grantId]/revoke/route.ts");
    const revokeRes = await revoke(
      new Request("http://localhost/api/subjects/x/grants/y/revoke", { method: "POST" }),
      {
        params: Promise.resolve({ profileId: String(childProfileId), grantId: String(grantId) }),
      },
    );
    assert.equal(revokeRes.status, 200);

    for (const [path, query] of [
      ["labs", childQuery()],
      ["search", `?q=Glucose&profile=${childProfileId}`],
      ["timeline", childQuery()],
      ["tasks", `?bucket=all&profile=${childProfileId}`],
      ["meds", childQuery()],
      ["appointments", childQuery()],
    ]) {
      const res = await call(CAREGIVER, path, query);
      assert.equal(res.status, 404, `${path} denied after revoke`);
    }
    setSession(CAREGIVER);
    const { GET: packetGet } =
      await import("../../src/app/api/visit-preparations/[id]/packet-data/route.ts");
    const packetRes = await packetGet(
      new Request(
        `http://localhost/api/visit-preparations/x/packet-data?profile=${childProfileId}`,
      ),
      { params: Promise.resolve({ id: String(childDraftId) }) },
    );
    assert.equal(packetRes.status, 404, "packet-data denied after revoke");
    setSession(OWNER);
  });

  test("two concurrent child-bound chat sessions work; switching subject mid-thread is denied", async () => {
    const ask = async (sessionId, extra = {}) => {
      setSession(CAREGIVER);
      const { POST } = await import("../../src/app/api/chatbot/chat/route.ts");
      const res = await POST(
        new Request("http://localhost/api/chatbot/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId,
            userMessage: "what is my latest HbA1c",
            ...extra,
          }),
        }),
      );
      return { status: res.status, body: await res.json() };
    };
    const a = await ask("exit-a", { profileId: String(childProfileId) });
    assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 200));
    assert.ok(a.body.reply.includes("7.1"));
    const b = await ask("exit-b", { profileId: String(childProfileId) });
    assert.equal(b.status, 200, "second concurrent session also serves the child subject");

    const switched = await ask("exit-a", {});
    assert.equal(switched.status, 404, "dropping the subject mid-thread is denied");
    const stillOk = await ask("exit-a", { profileId: String(childProfileId) });
    assert.equal(stillOk.status, 200, "binding intact after the denied attempt");
    setSession(OWNER);
  });
});
