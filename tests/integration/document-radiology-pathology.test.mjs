// F08 slice 4 (Stage 5): radiology + pathology verbatim text
// preservation. Negation, uncertainty, laterality and comparisons
// survive byte-for-byte; images get no interpretation; amended
// pathology stays a distinct linked document.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_rp_owner";
const CAREGIVER = "user_rp_caregiver";

let mongod;
let connectDB;
let Report;
let LabResult;
let MedicalDocument;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_rad_path");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  process.env.STORAGE_PROVIDER = "cloudinary";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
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
    MedicalDocument.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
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

const FINDINGS =
  "No definite nodule is identified in the right lung. Possible small opacity in the left lower zone, uncertain significance. Findings compared with the prior study dated 2025-11-02: unchanged.";
const IMPRESSION = "No acute abnormality in the imaged right knee. Clinical correlation advised.";

describe("radiology verbatim capture (F08 slice 4)", () => {
  test("negation/laterality/comparison survive byte-for-byte; no interpretation, no tasks", async () => {
    const created = await upload(OWNER, "xray-report.pdf");
    assert.equal(created.body.document.suggestedType, "radiology_text");
    const id = created.body.document.id;

    const wrongType = await postDoc(OWNER, id, "radiology", {
      sections: [{ heading: "Findings", verbatimText: FINDINGS }],
    });
    assert.equal(wrongType.status, 409);
    assert.equal(wrongType.body.code, "NOT_RADIOLOGY");

    assert.equal((await classify(OWNER, id, "radiology_text")).status, 200);

    const captured = await postDoc(OWNER, id, "radiology", {
      studyDate: "2026-03-01",
      sections: [
        { heading: "Findings", verbatimText: FINDINGS, page: 1 },
        { heading: "Impression", verbatimText: IMPRESSION, page: 2 },
      ],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body).slice(0, 300));
    assert.equal(captured.body.document.radiology.sections[0].verbatimText, FINDINGS);
    assert.equal(captured.body.document.radiology.sections[1].verbatimText, IMPRESSION);
    assert.equal(captured.body.document.radiology.studyDate, "2026-03-01");

    const reviewed = await postDoc(OWNER, id, "review-radiology", { confirm: true });
    assert.equal(reviewed.status, 200);
    assert.equal(
      (await postDoc(OWNER, id, "radiology", { sections: [{ verbatimText: "edit" }] })).status,
      409,
    );

    assert.equal(await Report.countDocuments({}), 0, "no lab report created from an image/report");
    assert.equal(await LabResult.countDocuments({}), 0, "no image interpretation into lab rows");

    setSession(OWNER);
    const { GET } = await import("../../src/app/api/tasks/route.ts");
    const tasks = await (await GET(new Request("http://localhost/api/tasks?bucket=all"))).json();
    assert.ok(!JSON.stringify(tasks).includes("definite nodule"), "findings never become tasks");
  });

  test("child radiology doc is grantee-readable, grantee capture denied", async () => {
    const created = await upload(OWNER, "xray-report.pdf", String(childProfileId));
    const id = created.body.document.id;
    assert.equal(
      (await classify(OWNER, id, "radiology_text", `?profile=${childProfileId}`)).status,
      200,
    );

    const granteeCapture = await postDoc(
      CAREGIVER,
      id,
      "radiology",
      { sections: [{ verbatimText: FINDINGS }] },
      `?profile=${childProfileId}`,
    );
    assert.equal(granteeCapture.status, 404);
    setSession(CAREGIVER);
    const { GET } = await import("../../src/app/api/documents/[id]/route.ts");
    const read = await GET(
      new Request(`http://localhost/api/documents/x?profile=${childProfileId}`),
      { params: Promise.resolve({ id: String(id) }) },
    );
    assert.equal(read.status, 200);
    setSession(OWNER);
  });
});

describe("pathology verbatim capture (F08 slice 4)", () => {
  test("specimen + sections preserved; amended report stays a distinct linked document", async () => {
    const first = await upload(OWNER, "biopsy-pathology.pdf");
    assert.equal(first.body.document.suggestedType, "pathology");
    const firstId = first.body.document.id;
    assert.equal((await classify(OWNER, firstId, "pathology")).status, 200);

    const captured = await postDoc(OWNER, firstId, "pathology", {
      specimenPrintedText: "Skin punch biopsy, right forearm (as printed)",
      reportState: "preliminary",
      sections: [
        {
          heading: "Microscopy",
          verbatimText: "No malignancy is identified in the sections examined.",
        },
        {
          heading: "Diagnosis (preliminary)",
          verbatimText: "Benign lesion, pending final review.",
        },
      ],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body).slice(0, 300));
    assert.equal(captured.body.document.pathology.reportState, "preliminary");

    // Amended report arrives as its OWN document linked to the first.
    const second = await upload(OWNER, "biopsy-pathology-amended.pdf");
    const secondId = second.body.document.id;
    assert.equal((await classify(OWNER, secondId, "pathology")).status, 200);
    const amended = await postDoc(OWNER, secondId, "pathology", {
      specimenPrintedText: "Skin punch biopsy, right forearm (as printed)",
      reportState: "amended",
      addendumOfId: firstId,
      sections: [
        {
          heading: "Diagnosis (amended)",
          verbatimText: "Amended diagnosis replaces the preliminary wording.",
        },
      ],
    });
    assert.equal(amended.status, 200, JSON.stringify(amended.body).slice(0, 300));
    assert.equal(amended.body.document.pathology.addendumOfId, firstId);
    assert.equal(amended.body.document.pathology.reportState, "amended");

    // Invalid linkage (self-reference / foreign) rejects.
    const badLink = await upload(OWNER, "biopsy-pathology-2.pdf");
    await classify(OWNER, badLink.body.document.id, "pathology");
    const bad = await postDoc(OWNER, badLink.body.document.id, "pathology", {
      reportState: "amended",
      addendumOfId: String(new mongoose.Types.ObjectId()),
      sections: [{ verbatimText: "x" }],
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "ADDENDUM_INVALID");

    // Original document untouched by the amendment.
    const original = await MedicalDocument.findById(firstId).lean();
    assert.equal(original.pathology.reportState, "preliminary");
    assert.equal(
      original.pathology.sections[1].verbatimText,
      "Benign lesion, pending final review.",
    );
  });
});
