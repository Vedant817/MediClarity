// F01 binding (Stage 4): retest reminders carry their subject
// through the sweep (anchors only from that subject's labs), and
// voice sessions/seeds/context bind to the resolved subject with
// grantee writes denied.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_sv_owner";
const CAREGIVER = "user_sv_caregiver";
const SECRET = "s".repeat(48);

let mongod;
let connectDB;
let LabResult;
let Medication;
let RetestReminder;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let VoiceConversationSeed;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_sv");
  process.env.VOICE_CAPABILITY_SECRET = SECRET;
  process.env.VOICE_SERVICE_SECRET = SECRET;
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ VoiceConversationSeed } = await import("../../src/models/voiceConversationSeed.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    RetestReminder.init(),
    VoiceConversationSeed.init(),
  ]);
  setSession(OWNER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function tshLab(profileId, value, day) {
  return {
    userId: OWNER,
    profileId,
    canonicalName: "TSH",
    test: "TSH",
    value,
    unit: "mIU/L",
    ucumUnit: "mIU/L",
    refMin: 0.4,
    refMax: 4.5,
    flag: "normal",
    date: new Date(day),
    source: "ocr",
    original: { test: "TSH", value, unit: "mIU/L" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  };
}

let childProfileId;

beforeEach(async () => {
  await Promise.all([
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    RetestReminder.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    VoiceConversationSeed.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";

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

  const { default: Report } = await import("../../src/models/report.ts");
  const selfReport = await Report.create({
    userId: OWNER,
    profileId: null,
    fileUrl: "https://example.invalid/self.pdf",
    summary: "self",
    ocr: "x",
  });
  const childReport = await Report.create({
    userId: OWNER,
    profileId: child._id,
    fileUrl: "https://example.invalid/child.pdf",
    summary: "child",
    ocr: "x",
  });
  await LabResult.create({
    ...tshLab(null, 1.1, "2026-01-01T00:00:00.000Z"),
    reportId: selfReport._id,
  });
  await LabResult.create({
    ...tshLab(child._id, 9.9, "2026-03-01T00:00:00.000Z"),
    reportId: childReport._id,
  });
  await Medication.create({
    userId: OWNER,
    name: "OwnerMed",
    source: "manual",
    status: "active",
  });
  setSession(OWNER);
});

async function createReminder(userId, body) {
  setSession(userId);
  const { POST } = await import("../../src/app/api/reminders/route.ts");
  const res = await POST(
    new Request("http://localhost/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function listReminders(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/reminders/route.ts");
  const res = await GET(new Request(`http://localhost/api/reminders${query}`));
  return { status: res.status, body: await res.json() };
}

describe("subject-bound reminders (F01)", () => {
  test("create binds profileId; grantee write denied; list scopes anchors per subject", async () => {
    const childCreated = await createReminder(OWNER, {
      bundleId: "thyroid",
      intervalMonths: 6,
      profileId: String(childProfileId),
    });
    assert.equal(childCreated.status, 200);
    assert.equal(childCreated.body.reminder.profileId, String(childProfileId));

    const selfCreated = await createReminder(OWNER, { bundleId: "thyroid", intervalMonths: 6 });
    assert.equal(selfCreated.body.reminder.profileId, null);

    const granteeWrite = await createReminder(CAREGIVER, {
      bundleId: "lipids",
      intervalMonths: 6,
      profileId: String(childProfileId),
    });
    assert.equal(granteeWrite.status, 404);

    const childList = await listReminders(OWNER, `?profile=${childProfileId}`);
    assert.equal(childList.body.reminders.length, 1);
    assert.equal(childList.body.reminders[0].profileId, String(childProfileId));
    assert.equal(childList.body.reminders[0].analytesDetail[0].lastReportDay, "2026-03-01");

    const selfList = await listReminders(OWNER);
    assert.equal(selfList.body.reminders.length, 1);
    assert.equal(selfList.body.reminders[0].analytesDetail[0].lastReportDay, "2026-01-01");
  });

  test("sweep anchors each reminder only on its own subject's labs", async () => {
    await createReminder(OWNER, { bundleId: "thyroid", intervalMonths: 6 });
    await createReminder(OWNER, {
      bundleId: "thyroid",
      intervalMonths: 6,
      profileId: String(childProfileId),
    });

    const sent = [];
    const deps = (now) => ({
      now,
      secret: SECRET,
      appUrl: "https://app.example.test",
      resolveEmail: async () => "owner@example.test",
      consentWithdrawn: async () => false,
      transport: {
        send: async (message) => {
          sent.push(message);
        },
      },
    });
    const { sweepRetestReminders } = await import("../../src/lib/retest-sweep.ts");

    // 2026-08-10 IST: self anchor Jan 1 + 6mo = Jul 1 (due);
    // child anchor Mar 1 + 6mo = Sep 1 (not due). If the sweep read
    // across subjects, the self clock would anchor on the child's
    // newer March lab and nothing would send.
    const first = await sweepRetestReminders(deps(new Date("2026-08-10T05:00:00.000Z")));
    assert.equal(first.sent, 1, "only the self reminder is due in August");
    assert.equal(sent.length, 1);

    const second = await sweepRetestReminders(deps(new Date("2026-09-05T05:00:00.000Z")));
    assert.equal(second.sent, 1, "the child reminder becomes due in September");
    assert.equal(sent.length, 2);
  });
});

describe("subject-bound voice (F01)", () => {
  test("capability claim round-trips the bound profile; legacy tokens stay claim-free", async () => {
    const { createVoiceCapability, verifyVoiceCapability } =
      await import("../../src/lib/voice-auth.ts");
    const sid = randomUUID();
    const bound = createVoiceCapability(OWNER, sid, "en-IN", {
      profileId: String(childProfileId),
    });
    const claims = verifyVoiceCapability(bound.token);
    assert.equal(claims?.profileId, String(childProfileId));

    const legacy = createVoiceCapability(OWNER, sid, "en-IN");
    assert.equal(verifyVoiceCapability(legacy.token)?.profileId, undefined);
  });

  test("seeds store and load only under their bound subject", async () => {
    const { storeVoiceConversationSeed, loadVoiceConversationSeed } =
      await import("../../src/lib/voice-conversation-seed.ts");
    const sid = randomUUID();
    await storeVoiceConversationSeed({
      sessionId: sid,
      userId: OWNER,
      turns: [{ role: "user", content: "child turn" }],
      profileId: String(childProfileId),
    });
    assert.equal((await loadVoiceConversationSeed(sid, OWNER, String(childProfileId)))?.length, 1);
    assert.equal(
      await loadVoiceConversationSeed(sid, OWNER, null),
      undefined,
      "self load cannot read child seed",
    );
    assert.equal(
      await loadVoiceConversationSeed(sid, CAREGIVER, String(childProfileId)),
      undefined,
      "another user cannot load the seed",
    );

    const selfSid = randomUUID();
    await storeVoiceConversationSeed({
      sessionId: selfSid,
      userId: OWNER,
      turns: [{ role: "user", content: "self turn" }],
      profileId: null,
    });
    assert.equal((await loadVoiceConversationSeed(selfSid, OWNER, null))?.length, 1);
    assert.equal(
      await loadVoiceConversationSeed(selfSid, OWNER, String(childProfileId)),
      undefined,
    );
  });

  test("patient voice context scopes labs per subject and withholds account kinds for non-self", async () => {
    const { resolveSubject } = await import("../../src/lib/subject.ts");
    const { getPatientVoiceContext } = await import("../../src/lib/patient-context.ts");

    const childSubject = await resolveSubject(OWNER, String(childProfileId));
    const childCtx = await getPatientVoiceContext(OWNER, "en-IN", childSubject);
    const childJson = JSON.stringify(childCtx);
    assert.ok(childJson.includes("9.9"), "child TSH present");
    assert.ok(!childJson.includes("1.1"), "self TSH absent");
    assert.ok(!childJson.includes("OwnerMed"), "medications withheld for non-self subject");

    const selfSubject = await resolveSubject(OWNER, null);
    const selfCtx = await getPatientVoiceContext(OWNER, "en-IN", selfSubject);
    const selfJson = JSON.stringify(selfCtx);
    assert.ok(selfJson.includes("1.1"));
    assert.ok(selfJson.includes("OwnerMed"));
  });

  test("voice session mint denies grantee writes for a granted subject before lease/budget", async () => {
    setSession(CAREGIVER);
    const { POST } = await import("../../src/app/api/voice/session/route.ts");
    const res = await POST(
      new Request("http://localhost/api/voice/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale: "en-IN", profileId: String(childProfileId) }),
      }),
    );
    assert.equal(res.status, 404);
    setSession(OWNER);
  });
});
