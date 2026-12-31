// F08 slice 2 (Stage 5): discharge-summary structured capture —
// verbatim instructions, owner-entered dates, and approved
// follow-ups that surface as F10 tasks (never inferred dates).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_dis_owner";
const CAREGIVER = "user_dis_caregiver";

let mongod;
let connectDB;
let MedicalDocument;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let HealthTask;
let calendarDay;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_discharge");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  process.env.STORAGE_PROVIDER = "cloudinary";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: MedicalDocument } = await import("../../src/models/medicalDocument.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: HealthTask } = await import("../../src/models/healthTask.ts"));
  ({ calendarDay } = await import("../../src/lib/report-date.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    MedicalDocument.init(),
    HealthTask.init(),
  ]);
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
    MedicalDocument.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    HealthTask.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  process.env.FEATURE_DOCUMENT_ORGANIZER = "true";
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
  setSession(OWNER);
});

async function upload(userId, { filename = "discharge-summary.pdf", profileId } = {}) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/documents/route.ts");
  const form = new FormData();
  form.set(
    "file",
    new File([Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF")], filename, {
      type: "application/pdf",
    }),
  );
  form.set("consentConfirmed", "true");
  if (profileId) form.set("profileId", profileId);
  const res = await POST(
    new Request("http://localhost/api/documents", { method: "POST", body: form }),
  );
  return { status: res.status, body: await res.json() };
}

async function classify(userId, id, documentType, query = "") {
  setSession(userId);
  const { PATCH } = await import("../../src/app/api/documents/[id]/route.ts");
  const res = await PATCH(
    new Request(`http://localhost/api/documents/x${query}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentType }),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

async function capture(userId, id, body, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/documents/[id]/discharge/route.ts");
  const res = await POST(
    new Request(`http://localhost/api/documents/x/discharge${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

async function review(userId, id, body = { confirm: true }, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/documents/[id]/review-discharge/route.ts");
  const res = await POST(
    new Request(`http://localhost/api/documents/x/review-discharge${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

async function listTasks(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/tasks/route.ts");
  const res = await GET(new Request(`http://localhost/api/tasks?bucket=all${query}`));
  return { status: res.status, body: await res.json() };
}

function goodCapture(today) {
  return {
    admissionDate: "2026-03-01",
    dischargeDate: "2026-03-05",
    instructions: [
      { printedText: "Take rest for two weeks", certainty: "clear" },
      { printedText: "smudged line about diet", certainty: "unclear" },
    ],
    followUps: [
      { printedText: "Repeat CBC in 2 weeks", proposedDay: today, approved: true },
      { printedText: "Review in 3 months", proposedDay: "2027-03-05", approved: false },
      { printedText: "Approved but dateless", proposedDay: null, approved: true },
    ],
  };
}

describe("discharge structured capture (F08 slice 2)", () => {
  test("capture validates dates verbatim; review locks; approved follow-up becomes a task", async () => {
    const today = calendarDay(new Date());
    const created = await upload(OWNER, {});
    assert.equal(created.status, 201);
    assert.equal(created.body.document.suggestedType, "discharge_summary");
    const id = created.body.document.id;

    const wrongType = await capture(OWNER, id, goodCapture(today));
    assert.equal(wrongType.status, 409, "wrong type first: still unclassified");
    assert.equal(wrongType.body.code, "NOT_DISCHARGE");

    assert.equal((await classify(OWNER, id, "discharge_summary")).status, 200);

    const badOrder2 = await capture(OWNER, id, {
      admissionDate: "2026-03-10",
      dischargeDate: "2026-03-05",
    });
    assert.equal(badOrder2.status, 400);
    assert.equal(badOrder2.body.code, "DATE_ORDER");

    const saved = await capture(OWNER, id, goodCapture(today));
    assert.equal(saved.status, 200, JSON.stringify(saved.body).slice(0, 300));
    assert.equal(saved.body.document.discharge.admissionDate, "2026-03-01");
    assert.equal(saved.body.document.discharge.instructions[1].certainty, "unclear");

    // Unreviewed captures never become tasks.
    const beforeReview = await listTasks(OWNER);
    assert.ok(!beforeReview.body.tasks.some((t) => t.kind === "discharge_followup"));

    assert.equal((await review(OWNER, id, {})).status, 400, "confirm is required");
    const reviewed = await review(OWNER, id);
    assert.equal(reviewed.status, 200);
    assert.equal(reviewed.body.approvedFollowUps, 2, "approved count includes dateless approved");

    const locked = await capture(OWNER, id, goodCapture(today));
    assert.equal(locked.status, 409);
    assert.equal(locked.body.code, "ALREADY_REVIEWED");

    const tasks = await listTasks(OWNER);
    const dischargeTasks = tasks.body.tasks.filter((t) => t.kind === "discharge_followup");
    assert.equal(dischargeTasks.length, 1, "only the approved, dated follow-up becomes a task");
    assert.equal(dischargeTasks[0].title, "Repeat CBC in 2 weeks");
    assert.equal(dischargeTasks[0].dueDay, today);
    assert.equal(dischargeTasks[0].dedupeKey, `discharge-followup:${id}:0`);
  });

  test("subject scoping: child discharge tasks stay in child scope; grantee cannot capture", async () => {
    const today = calendarDay(new Date());
    const created = await upload(OWNER, { profileId: String(childProfileId) });
    const id = created.body.document.id;
    assert.equal(
      (await classify(OWNER, id, "discharge_summary", `?profile=${childProfileId}`)).status,
      200,
    );

    const granteeCapture = await capture(
      CAREGIVER,
      id,
      goodCapture(today),
      `?profile=${childProfileId}`,
    );
    assert.equal(granteeCapture.status, 404);

    assert.equal(
      (await capture(OWNER, id, goodCapture(today), `?profile=${childProfileId}`)).status,
      200,
    );
    assert.equal(
      (await review(OWNER, id, { confirm: true }, `?profile=${childProfileId}`)).status,
      200,
    );

    const selfTasks = await listTasks(OWNER);
    assert.ok(!selfTasks.body.tasks.some((t) => t.kind === "discharge_followup"));

    const childTasks = await listTasks(OWNER, `&profile=${childProfileId}`);
    assert.ok(childTasks.body.tasks.some((t) => t.kind === "discharge_followup"));

    const granteeTasks = await listTasks(CAREGIVER, `&profile=${childProfileId}`);
    assert.ok(granteeTasks.body.tasks.some((t) => t.kind === "discharge_followup"));
    setSession(OWNER);
  });
});
