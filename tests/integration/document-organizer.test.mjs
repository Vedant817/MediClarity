// F08 first slice (Stage 5): flag-gated document-only storage path
// for prescriptions — distinct from lab extraction (no reports or
// lab rows are created), owner-confirmed classification, verbatim
// transcription, and review that creates only PENDING medicine
// mentions for clear items (unclear/duplicate items never do).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_doc_owner";
const CAREGIVER = "user_doc_caregiver";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let MedicalDocument;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_documents");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  process.env.STORAGE_PROVIDER = "cloudinary";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: MedicalDocument } = await import("../../src/models/medicalDocument.ts"));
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
    MedicalDocument.init(),
    Medication.init(),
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
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    MedicalDocument.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  process.env.FEATURE_DOCUMENT_ORGANIZER = "true";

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
  await Medication.create({
    userId: OWNER,
    name: "OwnerMed",
    source: "manual",
    status: "active",
  });
  setSession(OWNER);
});

function uploadForm({ filename = "prescription-dr.pdf", consent = "true", profileId } = {}) {
  const form = new FormData();
  form.set(
    "file",
    new File([Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF")], filename, {
      type: "application/pdf",
    }),
  );
  if (consent !== null) form.set("consentConfirmed", consent);
  if (profileId) form.set("profileId", profileId);
  return form;
}

async function upload(userId, opts) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/documents/route.ts");
  const res = await POST(
    new Request("http://localhost/api/documents", { method: "POST", body: uploadForm(opts) }),
  );
  return { status: res.status, body: await res.json() };
}

async function classify(userId, id, query = "", documentType = "prescription") {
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

async function setItems(userId, id, items, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/documents/[id]/prescription-items/route.ts");
  const res = await POST(
    new Request(`http://localhost/api/documents/x/prescription-items${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

async function review(userId, id, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/documents/[id]/review-prescription/route.ts");
  const res = await POST(
    new Request(`http://localhost/api/documents/x/review-prescription${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

describe("document organizer: storage + classification (F08)", () => {
  test("flag off disables the surface; consent is required; upload lands document-only", async () => {
    delete process.env.FEATURE_DOCUMENT_ORGANIZER;
    assert.equal((await upload(OWNER, {})).status, 404);
    process.env.FEATURE_DOCUMENT_ORGANIZER = "true";

    assert.equal((await upload(OWNER, { consent: null })).status, 400);

    const created = await upload(OWNER, {});
    assert.equal(created.status, 201, JSON.stringify(created.body).slice(0, 300));
    const doc = created.body.document;
    assert.equal(doc.documentType, "unknown");
    assert.equal(doc.suggestedType, "prescription");
    assert.equal(doc.classificationConfirmed, false);
    assert.equal(await Report.countDocuments({}), 0, "no lab report is created");
    assert.equal(await LabResult.countDocuments({}), 0, "no lab rows are extracted");
    setSession(OWNER);
  });

  test("owner confirms type; items transcribe verbatim; review creates pending only for clear items", async () => {
    const created = await upload(OWNER, {});
    const id = created.body.document.id;

    const classified = await classify(OWNER, id);
    assert.equal(classified.status, 200);
    assert.equal(classified.body.document.documentType, "prescription");
    assert.equal(classified.body.document.classificationConfirmed, true);

    const items = await setItems(OWNER, id, [
      {
        printedText: "Metformin 500mg twice daily after food",
        name: "Metformin",
        strength: "500mg",
        frequency: "twice daily",
        certainty: "clear",
      },
      { printedText: "illegible scribble 5mg", certainty: "unclear" },
      { printedText: "OwnerMed tonic daily", name: "OwnerMed", certainty: "clear" },
      { printedText: "mystery tablet", certainty: "clear" },
    ]);
    assert.equal(items.status, 200, JSON.stringify(items.body).slice(0, 300));
    assert.equal(
      items.body.document.prescription.items[0].printedText,
      "Metformin 500mg twice daily after food",
    );

    const reviewed = await review(OWNER, id);
    assert.equal(reviewed.status, 200);
    assert.deepEqual(
      reviewed.body.added.map((a) => a.name),
      ["Metformin"],
    );
    assert.deepEqual(reviewed.body.skipped.map((s) => s.reason).sort(), [
      "duplicate",
      "no-name",
      "unclear",
    ]);

    const metformin = await Medication.findOne({ name: "Metformin" }).lean();
    assert.equal(
      metformin.status,
      "pending",
      "review creates pending mentions, never active entries",
    );
    assert.equal(metformin.printedText, "Metformin 500mg twice daily after food");
    assert.equal(metformin.dose, "500mg");

    const relocked = await setItems(OWNER, id, []);
    assert.equal(relocked.status, 409);
    assert.equal(relocked.body.code, "ALREADY_REVIEWED");

    const again = await review(OWNER, id);
    assert.equal(again.body.alreadyReviewed, true);
    assert.deepEqual(again.body.added, []);
    assert.equal(
      await Medication.countDocuments({ name: "Metformin" }),
      1,
      "no duplicate on re-review",
    );
  });
});

describe("document organizer: subject scoping (F01+F08)", () => {
  test("child documents list/read for grantee; writes denied; delete scoped", async () => {
    const created = await upload(OWNER, { profileId: String(childProfileId) });
    assert.equal(created.status, 201);
    const id = created.body.document.id;
    assert.equal(created.body.document.profileId, String(childProfileId));

    const { GET } = await import("../../src/app/api/documents/route.ts");
    setSession(CAREGIVER);
    const childList = await GET(
      new Request(`http://localhost/api/documents?profile=${childProfileId}`),
    );
    const childBody = await childList.json();
    assert.deepEqual(
      childBody.documents.map((d) => d.id),
      [id],
    );

    const selfListRes = await GET(new Request("http://localhost/api/documents"));
    assert.deepEqual((await selfListRes.json()).documents, []);

    assert.equal((await classify(CAREGIVER, id, `?profile=${childProfileId}`)).status, 404);

    setSession(OWNER);
    const { DELETE } = await import("../../src/app/api/documents/[id]/route.ts");
    const del = await DELETE(
      new Request(`http://localhost/api/documents/x?profile=${childProfileId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: String(id) }) },
    );
    assert.equal(del.status, 200);
    assert.equal(await MedicalDocument.findById(id), null);
  });
});
