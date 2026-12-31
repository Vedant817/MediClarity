// F09 groundwork (ADR-0051): emergency-card DATA CONTRACT only —
// default-off, owner-confirmed allergies/contacts, live-derived
// confirmed medications, stale warning + explicit unknowns. No
// rendering, no QR, no public surface exists in this slice.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_ec_owner";
const CAREGIVER = "user_ec_caregiver";

let mongod;
let connectDB;
let Medication;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let EmergencyCard;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_emergency_card");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: EmergencyCard } = await import("../../src/models/emergencyCard.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    EmergencyCard.init(),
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
    Medication.deleteMany({}),
    EmergencyCard.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
  process.env.FEATURE_EMERGENCY_CARD = "true";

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

async function putCard(userId, body, query = "") {
  setSession(userId);
  const { PUT } = await import("../../src/app/api/emergency-card/route.ts");
  const res = await PUT(
    new Request(`http://localhost/api/emergency-card${query}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function getCard(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/emergency-card/route.ts");
  const res = await GET(new Request(`http://localhost/api/emergency-card${query}`));
  return { status: res.status, body: await res.json() };
}

function goodCard(overrides = {}) {
  return {
    allergies: [{ printedText: "Peanuts" }],
    emergencyContact: {
      name: "Sam Owner",
      relationship: "spouse",
      phonePrintedText: "+91 90000 00000",
    },
    confirm: true,
    ...overrides,
  };
}

describe("emergency card contract (F09/ADR-0051)", () => {
  test("flag off disables both verbs; confirmation is mandatory", async () => {
    delete process.env.FEATURE_EMERGENCY_CARD;
    assert.equal((await getCard(OWNER)).status, 404);
    assert.equal((await putCard(OWNER, goodCard())).status, 404);
    process.env.FEATURE_EMERGENCY_CARD = "true";

    const unconfirmed = await putCard(OWNER, goodCard({ confirm: undefined }));
    assert.equal(unconfirmed.status, 400);
    assert.equal(await EmergencyCard.countDocuments({}), 0);
  });

  test("confirmed card derives only confirmed meds, lists unknowns, and warns when stale", async () => {
    await Medication.insertMany([
      {
        userId: OWNER,
        name: "ActiveMed",
        source: "manual",
        status: "active",
        confirmedAt: new Date(Date.now() - 86_400_000),
        updatedAt: new Date(Date.now() - 86_400_000),
      },
      {
        userId: OWNER,
        name: "PendingMed",
        source: "ocr",
        status: "pending",
        printedText: "PendingMed",
      },
    ]);

    const put = await putCard(OWNER, goodCard());
    assert.equal(put.status, 200);
    assert.equal(put.body.card.allergies[0].source, "owner-confirmed");
    assert.ok(put.body.card.allergies[0].confirmedAt);
    assert.deepEqual(
      put.body.card.medications.map((m) => m.name),
      ["ActiveMed"],
      "pending never populates",
    );
    assert.equal(put.body.card.staleMedications, false);
    assert.ok(put.body.card.unknowns.includes("clinician or hospital contact"));
    assert.ok(!put.body.card.unknowns.includes("emergency contact"));
    assert.match(put.body.card.disclaimer, /112/);
    assert.ok(
      !("qr" in put.body.card) && !("token" in put.body.card),
      "no QR/publication surface exists",
    );

    // A medication confirmed just after the card: stale warning appears.
    const cardConfirmedMs = Date.parse(put.body.card.confirmedAt);
    await Medication.create({
      userId: OWNER,
      name: "NewMed",
      source: "manual",
      status: "active",
      confirmedAt: new Date(cardConfirmedMs + 50),
      updatedAt: new Date(cardConfirmedMs + 50),
    });
    const stale = await getCard(OWNER);
    assert.equal(stale.body.card.staleMedications, true);
    assert.match(stale.body.card.staleWarning, /re-confirm/);

    // Re-confirming (after the med's stamp) clears staleness.
    await new Promise((resolve) => setTimeout(resolve, 80));
    await putCard(OWNER, goodCard());
    const fresh = await getCard(OWNER);
    assert.equal(fresh.body.card.staleMedications, false);
    assert.deepEqual(fresh.body.card.medications.map((m) => m.name).sort(), [
      "ActiveMed",
      "NewMed",
    ]);
  });

  test("missing card 404s; subject scoping: child card reads for grantee, writes owner-only", async () => {
    assert.equal((await getCard(OWNER)).status, 404);
    assert.equal((await getCard(OWNER)).body.code, "CARD_NOT_FOUND");

    const put = await putCard(OWNER, goodCard(), `?profile=${childProfileId}`);
    assert.equal(put.status, 200);
    assert.equal(put.body.card.profileId, String(childProfileId));

    const selfGet = await getCard(OWNER);
    assert.equal(selfGet.status, 404, "child card is not the self card");

    const granteeRead = await getCard(CAREGIVER, `?profile=${childProfileId}`);
    assert.equal(granteeRead.status, 200);
    assert.equal(granteeRead.body.card.allergies[0].printedText, "Peanuts");

    const granteeWrite = await putCard(CAREGIVER, goodCard(), `?profile=${childProfileId}`);
    assert.equal(granteeWrite.status, 404);
    setSession(OWNER);
  });
});
