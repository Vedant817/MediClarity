// F01 quarantine migration (Stage 4): legacy records whose subject
// cannot be proven are quarantined (hidden from subject-scoped
// reads) until the owner assigns them; single-subject accounts
// never quarantine; assignment validates ownership deny-by-default.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_q_owner";
const CAREGIVER = "user_q_caregiver";
const SOLO = "user_q_solo";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let TrendAnnotation;
let Conversation;
let AuditLog;
let seriesKeyOf;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_quarantine");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: TrendAnnotation } = await import("../../src/models/trendAnnotation.ts"));
  ({ default: Conversation } = await import("../../src/models/conversation.ts"));
  ({ default: AuditLog } = await import("../../src/models/auditLog.ts"));
  ({ seriesKeyOf } = await import("../../src/lib/trend-series.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    TrendAnnotation.init(),
    Conversation.init(),
    Medication.init(),
    AuditLog.init(),
  ]);
  for (const userId of [OWNER, CAREGIVER, SOLO]) {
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

function labDoc(reportId, userId, profileId, canonicalName, value) {
  return {
    userId,
    profileId,
    reportId,
    test: canonicalName,
    canonicalName,
    value,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    refMin: 70,
    refMax: 100,
    flag: "normal",
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: canonicalName, value, unit: "mg/dL" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  };
}

function keyOf(canonicalName) {
  return seriesKeyOf({
    canonicalName,
    test: canonicalName,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    loinc: null,
    localCode: null,
  });
}

let childProfileId;
let selfProfileId;
let glucoseKey;
let ferritinKey;
let sodiumKey;
let childLabId;
let selfLabId;
let annotationGlucoseId;
let annotationFerritinId;
let annotationSodiumId;
let manualMedId;
let childThreadId;
let selfThreadId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    TrendAnnotation.deleteMany({}),
    Conversation.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";

  const { ensureSelfSubject } = await import("../../src/lib/subject.ts");
  const ownerSelf = await ensureSelfSubject(OWNER);
  selfProfileId = ownerSelf.selfProfile._id;
  await ensureSelfSubject(CAREGIVER);
  await ensureSelfSubject(SOLO);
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
  const selfGlucose = await LabResult.create(labDoc(selfReport._id, OWNER, null, "Glucose", 95));
  const childGlucose = await LabResult.create(
    labDoc(childReport._id, OWNER, child._id, "Glucose", 111),
  );
  await LabResult.create(labDoc(childReport._id, OWNER, child._id, "Ferritin", 40));
  await LabResult.create(labDoc(selfReport._id, OWNER, null, "Sodium", 140));
  selfLabId = selfGlucose._id;
  childLabId = childGlucose._id;
  glucoseKey = keyOf("Glucose");
  ferritinKey = keyOf("Ferritin");
  sodiumKey = keyOf("Sodium");

  annotationGlucoseId = (
    await TrendAnnotation.create({
      userId: OWNER,
      seriesKey: glucoseKey,
      day: "2026-03-10",
      text: "started journaling",
    })
  )._id;
  annotationFerritinId = (
    await TrendAnnotation.create({
      userId: OWNER,
      seriesKey: ferritinKey,
      day: "2026-03-11",
      text: "child ferritin note",
    })
  )._id;
  annotationSodiumId = (
    await TrendAnnotation.create({
      userId: OWNER,
      seriesKey: sodiumKey,
      day: "2026-03-12",
      text: "self sodium note",
    })
  )._id;

  manualMedId = (
    await Medication.create({
      userId: OWNER,
      name: "ManualMed",
      source: "manual",
      status: "active",
    })
  )._id;

  const evidence = (labId) => [
    {
      labId: String(labId),
      reportId: "x",
      test: "T",
      date: "2026-03-01",
      printedValue: "1",
      printedUnit: "u",
      corrected: false,
      page: null,
    },
  ];
  childThreadId = (
    await Conversation.create({
      userId: OWNER,
      kind: "records-chat",
      sessionId: "q-child-thread",
      messages: [
        { role: "user", content: "latest?", timestamp: new Date() },
        {
          role: "assistant",
          content: "answer",
          timestamp: new Date(),
          evidence: evidence(childLabId),
        },
      ],
    })
  )._id;
  selfThreadId = (
    await Conversation.create({
      userId: OWNER,
      kind: "records-chat",
      sessionId: "q-self-thread",
      messages: [
        { role: "user", content: "latest?", timestamp: new Date() },
        {
          role: "assistant",
          content: "answer",
          timestamp: new Date(),
          evidence: evidence(selfLabId),
        },
      ],
    })
  )._id;
  await Conversation.create({
    userId: OWNER,
    kind: "records-chat",
    sessionId: "q-plain-thread",
    messages: [{ role: "user", content: "hello", timestamp: new Date() }],
  });
  setSession(OWNER);
});

async function scan(userId) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/subjects/quarantine/route.ts");
  const res = await POST();
  return { status: res.status, body: await res.json() };
}

async function listQuarantine(userId) {
  setSession(userId);
  const { GET } = await import("../../src/app/api/subjects/quarantine/route.ts");
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

async function assign(userId, body) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/subjects/quarantine/assign/route.ts");
  const res = await POST(
    new Request("http://localhost/api/subjects/quarantine/assign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

describe("subject quarantine migration (F01)", () => {
  test("flag off: scan is feature-disabled", async () => {
    delete process.env.FEATURE_FAMILY_VAULT;
    assert.equal((await scan(OWNER)).status, 404);
    process.env.FEATURE_FAMILY_VAULT = "true";
  });

  test("scan quarantines ambiguous annotations/meds/threads only in multi-subject accounts", async () => {
    const { status, body } = await scan(OWNER);
    assert.equal(status, 200);
    assert.equal(body.scan.multiSubject, true);
    assert.equal(body.scan.annotations.quarantined, 2, "glucose (mixed) + ferritin (child-only)");
    assert.equal(body.scan.medications.quarantined, 1);
    assert.equal(body.scan.conversations.quarantined, 2, "child-evidence + plain threads");

    assert.equal(
      (await TrendAnnotation.findById(annotationGlucoseId).lean()).subjectQuarantined,
      true,
    );
    assert.equal(
      (await TrendAnnotation.findById(annotationFerritinId).lean()).subjectQuarantined,
      true,
    );
    assert.notEqual(
      (await TrendAnnotation.findById(annotationSodiumId).lean()).subjectQuarantined,
      true,
    );
    assert.equal(
      (await Conversation.findById(selfThreadId).lean()).subjectQuarantined ?? false,
      false,
    );

    // Idempotent: a second scan changes nothing.
    const again = await scan(OWNER);
    assert.equal(again.body.scan.annotations.quarantined, 2);
    assert.equal(again.body.scan.conversations.quarantined, 2);

    // Solo account: nothing is ambiguous.
    const soloScan = await scan(SOLO);
    assert.equal(soloScan.body.scan.multiSubject, false);
    assert.equal(soloScan.body.scan.annotations.quarantined, 0);
    setSession(OWNER);
  });

  test("quarantined records hide from subject reads until assigned", async () => {
    await scan(OWNER);
    const { GET } = await import("../../src/app/api/trends/annotations/route.ts");
    const getAnnotations = async (seriesKey, query = "") => {
      const res = await GET(
        new Request(
          `http://localhost/api/trends/annotations?seriesKey=${encodeURIComponent(seriesKey)}${query}`,
        ),
      );
      return { status: res.status, body: await res.json() };
    };
    assert.equal(
      (await getAnnotations(glucoseKey)).body.annotations.length,
      0,
      "ambiguous glucose annotation hidden",
    );
    assert.equal(
      (await getAnnotations(sodiumKey)).body.annotations.length,
      1,
      "provably-self annotation visible",
    );

    const assigned = await assign(OWNER, {
      kind: "annotation",
      id: String(annotationGlucoseId),
      profileId: "self",
    });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.assigned.profileId, String(selfProfileId));
    assert.equal((await getAnnotations(glucoseKey)).body.annotations.length, 1);
    assert.equal(
      (await getAnnotations(glucoseKey, `&profile=${childProfileId}`)).body.annotations.length,
      0,
      "assigned-to-self annotation not visible under child",
    );

    // Meds: quarantined manual med hidden from list until assigned to child.
    const { GET: getMeds } = await import("../../src/app/api/meds/route.ts");
    const beforeAssign = await getMeds(new Request("http://localhost/api/meds"));
    assert.ok(!(await beforeAssign.json()).medications.some((m) => m.name === "ManualMed"));
    await assign(OWNER, {
      kind: "medication",
      id: String(manualMedId),
      profileId: String(childProfileId),
    });
    const afterAssign = await getMeds(
      new Request(`http://localhost/api/meds?profile=${childProfileId}`),
    );
    const medsBody = await afterAssign.json();
    assert.ok(medsBody.medications.some((m) => m.name === "ManualMed"));
  });

  test("quarantined threads refuse resume until assigned; assignment validates ownership", async () => {
    await scan(OWNER);
    const { POST: init } = await import("../../src/app/api/chatbot/initialize-session/route.ts");
    const tryInit = async (body) => {
      setSession(OWNER);
      const res = await init(
        new Request("http://localhost/api/chatbot/initialize-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      return res.status;
    };
    assert.equal(await tryInit({ sessionId: "q-child-thread" }), 404, "quarantined thread closed");
    assert.equal(
      await tryInit({ sessionId: "q-self-thread" }),
      200,
      "provably-self thread resumes",
    );

    const foreign = await assign(OWNER, {
      kind: "conversation",
      id: String(childThreadId),
      profileId: String(new mongoose.Types.ObjectId()),
    });
    assert.equal(foreign.status, 404);

    const asGrantee = await assign(CAREGIVER, {
      kind: "conversation",
      id: String(childThreadId),
      profileId: String(childProfileId),
    });
    assert.equal(asGrantee.status, 404, "only the account owner assigns");
    setSession(OWNER);

    const assigned = await assign(OWNER, {
      kind: "conversation",
      id: String(childThreadId),
      profileId: String(childProfileId),
    });
    assert.equal(assigned.status, 200);
    assert.equal(
      await tryInit({ sessionId: "q-child-thread", profileId: String(childProfileId) }),
      200,
    );
    assert.equal(
      await tryInit({ sessionId: "q-child-thread" }),
      404,
      "still bound to child after assign",
    );
  });

  test("list endpoint returns quarantined items without leaking across accounts", async () => {
    await scan(OWNER);
    const mine = await listQuarantine(OWNER);
    assert.equal(mine.body.quarantine.annotations.length, 2);
    assert.equal(mine.body.quarantine.medications.length, 1);
    assert.equal(mine.body.quarantine.conversations.length, 2);

    const theirs = await listQuarantine(CAREGIVER);
    assert.equal(theirs.body.quarantine.annotations.length, 0);
    assert.equal(theirs.body.quarantine.conversations.length, 0);
    setSession(OWNER);
  });
});
