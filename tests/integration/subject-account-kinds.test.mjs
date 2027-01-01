// F01 binding (Stage 4): appointments and medications carry
// profileId; timeline/tasks/chat/voice/export read joins scope by
// it instead of excluding account kinds for non-self subjects.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_ak_owner";
const CAREGIVER = "user_ak_caregiver";

let mongod;
let connectDB;
let Report;
let Medication;
let Appointment;
let RetestReminder;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let HealthTask;

function nextWeekday(target) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  while (d.getDay() !== target) d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}
const MONDAY = nextWeekday(1);

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_ak");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: HealthTask } = await import("../../src/models/healthTask.ts"));
  const { default: Provider } = await import("../../src/models/provider.ts");
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    HealthTask.init(),
    Medication.init(),
    Appointment.init(),
    RetestReminder.init(),
  ]);
  await Provider.create({
    id: "dr-ak",
    name: "Dr AK",
    specialty: "General",
    languages: ["en"],
    gender: "other",
    experience: 5,
    rating: 4.5,
    hospital: "QA Hospital",
    weeklyAvailability: [{ weekday: 1, slots: ["09:00", "10:00"] }],
  });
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
let childReportId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    Medication.deleteMany({}),
    Appointment.deleteMany({}),
    RetestReminder.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    HealthTask.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  process.env.FEATURE_HEALTH_TIMELINE = "true";
  process.env.FEATURE_HEALTH_TASKS = "true";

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
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  childReportId = childReport._id;
  setSession(OWNER);
});

async function createMed(userId, body) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/meds/route.ts");
  const res = await POST(
    new Request("http://localhost/api/meds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function listMeds(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/meds/route.ts");
  const res = await GET(new Request(`http://localhost/api/meds${query}`));
  return { status: res.status, body: await res.json() };
}

async function createAppointment(userId, body) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/appointments/route.ts");
  const res = await POST(
    new Request("http://localhost/api/appointments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function listAppointments(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/appointments/route.ts");
  const res = await GET(new Request(`http://localhost/api/appointments${query}`));
  return { status: res.status, body: await res.json() };
}

describe("subject-bound medications (F01)", () => {
  test("create binds profileId; list scopes per subject; grantee write denied", async () => {
    const childMed = await createMed(OWNER, {
      name: "ChildMed",
      profileId: String(childProfileId),
    });
    assert.equal(childMed.status, 201);
    assert.equal(String(childMed.body.medication.profileId), String(childProfileId));
    await createMed(OWNER, { name: "SelfMed" });

    const pendingChild = await Medication.create({
      userId: OWNER,
      profileId: childProfileId,
      name: "PendingChildMed",
      source: "ocr",
      status: "pending",
      printedText: "PendingChildMed",
      reportId: childReportId,
    });

    const asGrantee = await listMeds(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(asGrantee.status, 200);
    assert.deepEqual(asGrantee.body.medications.map((m) => m.name).sort(), [
      "ChildMed",
      "PendingChildMed",
    ]);
    assert.equal(asGrantee.body.subject.viaGrant, true);

    const selfList = await listMeds(OWNER);
    assert.deepEqual(
      selfList.body.medications.map((m) => m.name),
      ["SelfMed"],
    );

    const write = await createMed(CAREGIVER, {
      name: "GranteeMed",
      profileId: String(childProfileId),
    });
    assert.equal(write.status, 404);

    // Legacy pending mention without profileId inherits from its report on confirm.
    const legacyPending = await Medication.create({
      userId: OWNER,
      name: "LegacyPendingMed",
      source: "ocr",
      status: "pending",
      printedText: "LegacyPendingMed",
      reportId: childReportId,
    });
    setSession(OWNER);
    const { POST: confirm } = await import("../../src/app/api/meds/confirm/route.ts");
    const confirmed = await confirm(
      new Request("http://localhost/api/meds/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: String(legacyPending._id), decision: "current" }),
      }),
    );
    assert.equal(confirmed.status, 200);
    const confirmedBody = await confirmed.json();
    assert.equal(String(confirmedBody.medication.profileId), String(childProfileId));
    assert.ok(pendingChild, "seeded pending child med exists");
  });
});

describe("subject-bound appointments (F01)", () => {
  test("create binds profileId; list scopes per subject; grantee write denied", async () => {
    const booking = {
      providerId: "dr-ak",
      appointmentType: "check-up",
      date: MONDAY,
      time: "09:00",
      reason: "Child checkup visit",
      profileId: String(childProfileId),
    };
    const created = await createAppointment(OWNER, booking);
    assert.equal(created.status, 201, JSON.stringify(created.body).slice(0, 200));
    assert.equal(String(created.body.appointment.profileId), String(childProfileId));

    const selfCreated = await createAppointment(OWNER, {
      ...booking,
      time: "10:00",
      profileId: undefined,
    });
    assert.equal(selfCreated.status, 201);

    const granteeWrite = await createAppointment(CAREGIVER, { ...booking, time: "10:00" });
    assert.equal(granteeWrite.status, 404, "grantee cannot book for the granted subject");

    const childList = await listAppointments(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(childList.body.appointments.length, 1);
    assert.equal(String(childList.body.appointments[0].profileId), String(childProfileId));

    const selfList = await listAppointments(OWNER);
    assert.equal(selfList.body.appointments.length, 1);
    // Vault-on self appointments store the self profile id (legacy null
    // rows also match the self fragment).
    assert.ok(selfList.body.appointments[0].profileId);
    assert.notEqual(String(selfList.body.appointments[0].profileId), String(childProfileId));
  });
});

describe("account kinds in timeline/tasks/voice/export (F01)", () => {
  beforeEach(async () => {
    await createMed(OWNER, { name: "ChildMed", profileId: String(childProfileId) });
    await createMed(OWNER, { name: "SelfMed" });
    await Medication.create({
      userId: OWNER,
      profileId: childProfileId,
      name: "PendingChildMed",
      source: "ocr",
      status: "pending",
      printedText: "PendingChildMed",
      reportId: childReportId,
    });
    await Appointment.collection.insertOne({
      patientId: OWNER,
      profileId: childProfileId,
      providerId: "dr-ak",
      appointmentType: "check-up",
      date: "2026-04-15",
      time: "09:00",
      reason: "Child appointment",
      status: "attended",
      createdAt: new Date("2026-04-01T10:00:00.000Z"),
      updatedAt: new Date("2026-04-01T10:00:00.000Z"),
    });
    await RetestReminder.create({
      userId: OWNER,
      profileId: childProfileId,
      bundleId: "thyroid",
      analytes: ["TSH"],
      intervalMonths: 6,
      enabled: true,
      analyteState: { TSH: { anchorOverride: "2026-05-01" } },
      updatedAt: new Date("2026-05-01T10:00:00.000Z"),
    });
    await RetestReminder.create({
      userId: OWNER,
      profileId: childProfileId,
      bundleId: "vitamins",
      analytes: ["Vitamin D"],
      intervalMonths: 6,
      enabled: true,
    });
  });

  test("timeline child scope includes appointment/medication/reminder kinds, nothing excluded", async () => {
    setSession(OWNER);
    const { GET } = await import("../../src/app/api/timeline/route.ts");
    const res = await GET(
      new Request(`http://localhost/api/timeline?profile=${childProfileId}&limit=100`),
    );
    const body = await res.json();
    assert.equal(res.status, 200);
    const kinds = body.events.map((e) => e.kind);
    assert.ok(kinds.includes("appointment"), JSON.stringify(kinds));
    assert.ok(kinds.includes("medication_added"));
    assert.ok(kinds.includes("reminder_completed"));
    assert.deepEqual(body.coverage.subjectExcludedKinds, []);
  });

  test("tasks child scope derives med + reminder tasks for the child", async () => {
    setSession(OWNER);
    const { GET } = await import("../../src/app/api/tasks/route.ts");
    const res = await GET(
      new Request(`http://localhost/api/tasks?bucket=all&profile=${childProfileId}`),
    );
    const body = await res.json();
    assert.equal(res.status, 200);
    const keys = body.tasks.map((t) => t.dedupeKey);
    assert.ok(
      keys.some((k) => k.startsWith("med-pending:")),
      JSON.stringify(keys),
    );
    assert.ok(keys.some((k) => k.startsWith("reminder-no-anchor:") && k.endsWith(":Vitamin D")));
    assert.deepEqual(body.coverage.excludedKinds, []);
  });

  test("voice context for child includes child meds and the profile display name", async () => {
    const { resolveSubject } = await import("../../src/lib/subject.ts");
    const { getPatientVoiceContext } = await import("../../src/lib/patient-context.ts");
    const childSubject = await resolveSubject(OWNER, String(childProfileId));
    const ctx = await getPatientVoiceContext(OWNER, "en-IN", childSubject);
    const json = JSON.stringify(ctx);
    assert.ok(json.includes("ChildMed"));
    assert.ok(!json.includes("SelfMed"));
    assert.equal(ctx.displayName, "Kid");
  });

  test("export child bundle includes medications/appointments sections scoped", async () => {
    setSession(OWNER);
    const { GET } = await import("../../src/app/api/account/export/route.ts");
    const res = await GET(
      new Request(`http://localhost/api/account/export?profile=${childProfileId}`),
    );
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.medications.map((m) => m.name).sort(), ["ChildMed", "PendingChildMed"]);
    assert.equal(body.appointments.length, 1);
    assert.ok(!body.manifest.excludedSections.includes("medications"));
    assert.ok(!body.manifest.excludedSections.includes("appointments"));
    assert.ok(!body.manifest.excludedSections.includes("retestReminders"));
    assert.ok(body.manifest.excludedSections.includes("conversations"));
  });
});
