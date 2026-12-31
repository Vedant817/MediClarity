// F08 slice 5 (Stage 5): bills/insurance + dental/eye capture.
// Amounts/currencies preserved verbatim per entry (never parsed,
// summed, or converted); duplicates reported; conflicting sides
// surfaced without resolution; no coverage/schedule inference.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_bd_owner";
const CAREGIVER = "user_bd_caregiver";

let mongod;
let connectDB;
let MedicalDocument;
let Organization;
let Membership;
let Profile;
let SubjectGrant;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_bill_dental");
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

describe("billing capture (F08 slice 5)", () => {
  test("amounts/currencies verbatim incl. mixed + unreadable; duplicate receipt reported at review", async () => {
    const created = await upload(OWNER, "hospital-bill.pdf");
    assert.equal(created.body.document.suggestedType, "bill_insurance");
    const id = created.body.document.id;

    const wrongType = await postDoc(OWNER, id, "billing", { entries: [] });
    assert.equal(wrongType.status, 409);
    assert.equal(wrongType.body.code, "NOT_BILLING");

    assert.equal((await classify(OWNER, id, "bill_insurance")).status, 200);
    const captured = await postDoc(OWNER, id, "billing", {
      documentDate: "2026-03-05",
      receiptRefPrintedText: "BILL-7781",
      paymentNotePrintedText: "Part payment received ₹500 on 2026-03-05",
      entries: [
        {
          printedText: "Room charges",
          amountPrintedText: "₹1,250.00",
          currencyPrintedText: "INR",
          certainty: "clear",
        },
        {
          printedText: "Lab tests",
          amountPrintedText: "$40.00",
          currencyPrintedText: "USD",
          certainty: "clear",
        },
        {
          printedText: "Pharmacy",
          amountPrintedText: "₹1,2?0",
          currencyPrintedText: "INR",
          certainty: "unreadable",
        },
      ],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body).slice(0, 300));
    const entries = captured.body.document.billing.entries;
    assert.equal(entries[0].amountPrintedText, "₹1,250.00");
    assert.equal(entries[1].currencyPrintedText, "USD", "mixed currency preserved per entry");
    assert.equal(entries[2].amountPrintedText, "₹1,2?0", "unreadable amount stays explicit");
    assert.equal(entries[2].certainty, "unreadable");
    assert.ok(!JSON.stringify(captured.body).includes('"total"'), "no totals are computed");

    const reviewed = await postDoc(OWNER, id, "review-billing", { confirm: true });
    assert.equal(reviewed.status, 200);
    assert.deepEqual(reviewed.body.duplicates, []);

    // Second document with the same receipt ref + date -> duplicate reported.
    const second = await upload(OWNER, "hospital-bill-copy.pdf");
    const secondId = second.body.document.id;
    assert.equal((await classify(OWNER, secondId, "bill_insurance")).status, 200);
    assert.equal(
      (
        await postDoc(OWNER, secondId, "billing", {
          documentDate: "2026-03-05",
          receiptRefPrintedText: "BILL-7781",
          entries: [{ printedText: "Room charges", amountPrintedText: "₹1,250.00" }],
        })
      ).status,
      200,
    );
    const secondReview = await postDoc(OWNER, secondId, "review-billing", { confirm: true });
    assert.deepEqual(secondReview.body.duplicates, [id]);
  });
});

describe("dental/eye capture (F08 slice 5)", () => {
  test("side/tooth preserved verbatim; conflicts surfaced unresolved; ambiguous stays ambiguous", async () => {
    const created = await upload(OWNER, "dental-record.pdf");
    assert.equal(created.body.document.suggestedType, "dental_eye");
    const id = created.body.document.id;
    assert.equal((await classify(OWNER, id, "dental_eye")).status, 200);

    const captured = await postDoc(OWNER, id, "dental-eye", {
      specialty: "dental",
      recordDate: "2026-03-10",
      entries: [
        {
          printedText: "Crown placement explained",
          sidePrintedText: "right",
          toothNotationPrintedText: "46",
          certainty: "clear",
        },
        {
          printedText: "Crown placement explained",
          sidePrintedText: "left",
          toothNotationPrintedText: "46",
          certainty: "clear",
        },
        { printedText: "smudged code ??", certainty: "ambiguous" },
      ],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body).slice(0, 300));
    assert.equal(captured.body.document.dentalEye.entries[0].sidePrintedText, "right");
    assert.equal(captured.body.document.dentalEye.entries[2].certainty, "ambiguous");

    const reviewed = await postDoc(OWNER, id, "review-dental-eye", { confirm: true });
    assert.equal(reviewed.status, 200);
    assert.deepEqual(reviewed.body.conflicts, ["46"], "conflicting sides surfaced, never resolved");
  });

  test("child dental doc: grantee reads, capture denied", async () => {
    const created = await upload(OWNER, "dental-record.pdf", String(childProfileId));
    const id = created.body.document.id;
    assert.equal(
      (await classify(OWNER, id, "dental_eye", `?profile=${childProfileId}`)).status,
      200,
    );

    const denied = await postDoc(
      CAREGIVER,
      id,
      "dental-eye",
      { specialty: "dental", entries: [{ printedText: "x" }] },
      `?profile=${childProfileId}`,
    );
    assert.equal(denied.status, 404);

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
