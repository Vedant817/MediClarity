// F08 slice 3 (Stage 5): consultation notes (clinician text kept
// separate, manually selected follow-ups -> tasks) and vaccination
// certificates (verbatim doses, uncertain dates stay null, no
// inferred schedules, duplicate reporting at review).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_cv_owner";
const CAREGIVER = "user_cv_caregiver";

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
  process.env.MONGO_URI = mongod.getUri("mediclarity_consult_vacc");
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

async function upload(userId, filename, profileId) {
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

async function postDoc(userId, id, path, body, query = "") {
  setSession(userId);
  const mod = await import(`../../src/app/api/documents/[id]/${path}/route.ts`);
  const res = await mod.POST(
    new Request(`http://localhost/api/documents/x/${path}${query}`, {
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

describe("consultation notes (F08 slice 3)", () => {
  test("capture locks at review; only approved+dated follow-ups become tasks; revoked source resolves them", async () => {
    const today = calendarDay(new Date());
    const created = await upload(OWNER, "consult-note.pdf");
    assert.equal(created.body.document.suggestedType, "consultation_note");
    const id = created.body.document.id;

    const wrongType = await postDoc(OWNER, id, "consultation", {
      clinicianText: "Seen today.",
      followUps: [],
    });
    assert.equal(wrongType.status, 409);
    assert.equal(wrongType.body.code, "NOT_CONSULTATION");

    assert.equal((await classify(OWNER, id, "consultation_note")).status, 200);

    const captured = await postDoc(OWNER, id, "consultation", {
      clinicianText: "Patient reviewed. Continue current care.",
      visitDate: "2026-03-10",
      followUps: [
        { printedText: "Repeat labs in 4 weeks", proposedDay: today, approved: true },
        { printedText: "Dateless approved item", approved: true },
        { printedText: "Unapproved dated item", proposedDay: today, approved: false },
      ],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body).slice(0, 300));
    assert.equal(
      captured.body.document.consultation.clinicianText,
      "Patient reviewed. Continue current care.",
    );

    const beforeReview = await listTasks(OWNER);
    assert.ok(!beforeReview.body.tasks.some((t) => t.kind === "consultation_followup"));

    const reviewed = await postDoc(OWNER, id, "review-consultation", { confirm: true });
    assert.equal(reviewed.status, 200);
    assert.equal(reviewed.body.approvedFollowUps, 2);

    const locked = await postDoc(OWNER, id, "consultation", {
      clinicianText: "edit",
      followUps: [],
    });
    assert.equal(locked.status, 409);

    const tasks1 = await listTasks(OWNER);
    const mine = tasks1.body.tasks.filter((t) => t.kind === "consultation_followup");
    assert.equal(mine.length, 1);
    assert.equal(mine[0].title, "Repeat labs in 4 weeks");
    assert.equal(mine[0].dueDay, today);

    const tasks2 = await listTasks(OWNER);
    assert.equal(
      tasks2.body.tasks.filter((t) => t.kind === "consultation_followup").length,
      1,
      "re-derivation never duplicates",
    );

    // Revoked source: deleting the document resolves its task.
    setSession(OWNER);
    const { DELETE } = await import("../../src/app/api/documents/[id]/route.ts");
    const del = await DELETE(
      new Request("http://localhost/api/documents/x", { method: "DELETE" }),
      {
        params: Promise.resolve({ id: String(id) }),
      },
    );
    assert.equal(del.status, 200);
    const afterDelete = await listTasks(OWNER);
    const resolved = afterDelete.body.tasks.find((t) => t.kind === "consultation_followup");
    assert.equal(resolved.status, "completed");
    assert.equal(resolved.resolution, "source-resolved");
  });

  test("child consultation tasks stay in child scope; grantee capture denied", async () => {
    const today = calendarDay(new Date());
    const created = await upload(OWNER, "consult-note.pdf", String(childProfileId));
    const id = created.body.document.id;
    assert.equal(
      (await classify(OWNER, id, "consultation_note", `?profile=${childProfileId}`)).status,
      200,
    );
    const granteeCapture = await postDoc(
      CAREGIVER,
      id,
      "consultation",
      { clinicianText: "x", followUps: [] },
      `?profile=${childProfileId}`,
    );
    assert.equal(granteeCapture.status, 404);

    assert.equal(
      (
        await postDoc(
          OWNER,
          id,
          "consultation",
          {
            clinicianText: "Child seen.",
            followUps: [{ printedText: "Child follow-up", proposedDay: today, approved: true }],
          },
          `?profile=${childProfileId}`,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await postDoc(
          OWNER,
          id,
          "review-consultation",
          { confirm: true },
          `?profile=${childProfileId}`,
        )
      ).status,
      200,
    );

    const selfTasks = await listTasks(OWNER);
    assert.ok(!selfTasks.body.tasks.some((t) => t.kind === "consultation_followup"));
    const childTasks = await listTasks(OWNER, `&profile=${childProfileId}`);
    assert.ok(childTasks.body.tasks.some((t) => t.kind === "consultation_followup"));
    setSession(OWNER);
  });
});

describe("vaccination certificates (F08 slice 3)", () => {
  test("verbatim capture, uncertain dates stay null, in-doc duplicates reject, no tasks inferred", async () => {
    const created = await upload(OWNER, "vaccine-card.pdf");
    assert.equal(created.body.document.suggestedType, "vaccination_certificate");
    const id = created.body.document.id;
    assert.equal((await classify(OWNER, id, "vaccination_certificate")).status, 200);

    const dup = await postDoc(OWNER, id, "vaccination", {
      doses: [
        {
          vaccinePrintedText: "BCG",
          administeredDay: "2026-01-15",
          doseLabel: "Dose 1",
          identifier: "CERT-1",
        },
        {
          vaccinePrintedText: "BCG",
          administeredDay: "2026-01-15",
          doseLabel: "Dose 1",
          identifier: "CERT-1",
        },
      ],
    });
    assert.equal(dup.status, 400);
    assert.equal(dup.body.code, "DUPLICATE_DOSE");

    const captured = await postDoc(OWNER, id, "vaccination", {
      doses: [
        {
          vaccinePrintedText: "BCG",
          administeredDay: "2026-01-15",
          doseLabel: "Dose 1",
          organization: "City Clinic",
          identifier: "CERT-1",
        },
        { vaccinePrintedText: "OPV", administeredDay: null },
      ],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body).slice(0, 300));
    assert.equal(captured.body.document.vaccination.doses[1].administeredDay, null);

    const reviewed = await postDoc(OWNER, id, "review-vaccination", { confirm: true });
    assert.equal(reviewed.status, 200);
    assert.deepEqual(reviewed.body.duplicates, []);

    const tasks = await listTasks(OWNER);
    assert.ok(
      !tasks.body.tasks.some((t) => String(t.title).includes("BCG")),
      "vaccination doses never infer tasks or schedules",
    );

    // Second certificate with the same dose: duplicate reported at review.
    const second = await upload(OWNER, "vaccine-card-copy.pdf");
    const secondId = second.body.document.id;
    assert.equal((await classify(OWNER, secondId, "vaccination_certificate")).status, 200);
    assert.equal(
      (
        await postDoc(OWNER, secondId, "vaccination", {
          doses: [
            { vaccinePrintedText: "BCG", administeredDay: "2026-01-15", identifier: "CERT-1" },
          ],
        })
      ).status,
      200,
    );
    const secondReview = await postDoc(OWNER, secondId, "review-vaccination", { confirm: true });
    assert.deepEqual(secondReview.body.duplicates, ["BCG"]);
  });
});
