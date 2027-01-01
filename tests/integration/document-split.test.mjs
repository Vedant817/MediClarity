// F08 mixed-bundle splitting (Stage 5): a stored bundle splits
// into typed child documents by owner-declared page ranges.
// Children share the parent's stored object; deleting the parent
// is blocked while children live, and the shared object is
// destroyed only with its last referencing document.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_split_owner";
const CAREGIVER = "user_split_caregiver";

let mongod;
let connectDB;
let MedicalDocument;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_doc_split");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  process.env.STORAGE_PROVIDER = "cloudinary";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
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

async function split(userId, id, segments, query = "") {
  setSession(userId);
  const { POST } = await import("../../src/app/api/documents/[id]/split/route.ts");
  const res = await POST(
    new Request(`http://localhost/api/documents/x/split${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ segments }),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

async function deleteDoc(userId, id, query = "") {
  setSession(userId);
  const { DELETE } = await import("../../src/app/api/documents/[id]/route.ts");
  const res = await DELETE(
    new Request(`http://localhost/api/documents/x${query}`, { method: "DELETE" }),
    {
      params: Promise.resolve({ id: String(id) }),
    },
  );
  return { status: res.status, body: await res.json() };
}

async function listDocs(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/documents/route.ts");
  const res = await GET(new Request(`http://localhost/api/documents${query}`));
  return { status: res.status, body: await res.json() };
}

describe("mixed-bundle splitting (F08)", () => {
  test("split creates typed classified children sharing the parent storage; invalid segments reject", async () => {
    const created = await upload(OWNER, "bundle-scan.pdf");
    assert.equal(created.status, 201);
    const parent = created.body.document;
    assert.equal(parent.documentType, "unknown");

    const overlap = await split(OWNER, parent.id, [
      { fromPage: 1, toPage: 3, documentType: "prescription" },
      { fromPage: 3, toPage: 5, documentType: "vaccination_certificate" },
    ]);
    assert.equal(overlap.status, 400);
    assert.equal(overlap.body.code, "SEGMENTS_INVALID");

    const reversed = await split(OWNER, parent.id, [
      { fromPage: 5, toPage: 3, documentType: "prescription" },
    ]);
    assert.equal(reversed.status, 400);

    const done = await split(OWNER, parent.id, [
      { fromPage: 1, toPage: 2, documentType: "prescription" },
      { fromPage: 3, toPage: 5, documentType: "vaccination_certificate" },
      { fromPage: 6, toPage: 6, documentType: "unknown" },
    ]);
    assert.equal(done.status, 201, JSON.stringify(done.body).slice(0, 300));
    assert.equal(done.body.children.length, 3);
    const [rx, vacc, unknownChild] = done.body.children;
    assert.equal(rx.documentType, "prescription");
    assert.equal(rx.status, "classified");
    assert.equal(rx.classificationConfirmed, true);
    assert.deepEqual(rx.pageRange, { fromPage: 1, toPage: 2 });
    assert.equal(rx.sourceDocumentId, parent.id);
    assert.equal(vacc.documentType, "vaccination_certificate");
    assert.deepEqual(vacc.pageRange, { fromPage: 3, toPage: 5 });
    assert.equal(unknownChild.status, "stored", "unknown segments stay unclassified");
    assert.equal(unknownChild.classificationConfirmed, false);

    const storedChildren = await MedicalDocument.find({ sourceDocumentId: parent.id }).lean();
    assert.equal(storedChildren.length, 3);
    const parentStorageId = (await MedicalDocument.findById(parent.id).lean()).storageId;
    assert.ok(
      storedChildren.every((c) => c.storageId && c.storageId === parentStorageId),
      "children share the parent's stored object",
    );

    const listed = await listDocs(OWNER, `?sourceDocumentId=${parent.id}`);
    assert.equal(listed.body.documents.length, 3);
  });

  test("parent delete blocked while children live; shared storage destroyed only with last reference", async () => {
    const created = await upload(OWNER, "bundle-scan.pdf");
    const parentId = created.body.document.id;
    const done = await split(OWNER, parentId, [
      { fromPage: 1, toPage: 2, documentType: "prescription" },
      { fromPage: 3, toPage: 4, documentType: "pathology" },
    ]);
    const [c1, c2] = done.body.children;

    const blocked = await deleteDoc(OWNER, parentId);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "HAS_CHILDREN");

    const del1 = await deleteDoc(OWNER, c1.id);
    assert.equal(del1.status, 200);
    assert.equal(del1.body.storageDestroyed, false, "parent + sibling still reference the object");

    const del2 = await deleteDoc(OWNER, c2.id);
    assert.equal(del2.body.storageDestroyed, false, "parent still references the object");

    const delParent = await deleteDoc(OWNER, parentId);
    assert.equal(delParent.status, 200);
    assert.equal(
      delParent.body.storageDestroyed,
      true,
      "last reference destroys the shared object",
    );
    assert.equal(await MedicalDocument.countDocuments({}), 0);
  });

  test("subject binding: child bundle splits stay in child scope; grantee split denied", async () => {
    const created = await upload(OWNER, "bundle-scan.pdf", String(childProfileId));
    const parentId = created.body.document.id;

    const granteeSplit = await split(
      CAREGIVER,
      parentId,
      [{ fromPage: 1, toPage: 2, documentType: "prescription" }],
      `?profile=${childProfileId}`,
    );
    assert.equal(granteeSplit.status, 404);

    const done = await split(
      OWNER,
      parentId,
      [{ fromPage: 1, toPage: 2, documentType: "prescription" }],
      `?profile=${childProfileId}`,
    );
    assert.equal(done.status, 201);
    assert.equal(done.body.children[0].profileId, String(childProfileId));

    const selfList = await listDocs(OWNER);
    assert.ok(!selfList.body.documents.some((d) => d.id === parentId));
    const childList = await listDocs(CAREGIVER, `?profile=${childProfileId}`);
    assert.ok(childList.body.documents.some((d) => d.id === parentId));
    setSession(OWNER);
  });
});
