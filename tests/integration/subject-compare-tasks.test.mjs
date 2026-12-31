// F01 joins (Stage 4): report compare and F10 task derivation are
// subject-scoped. Mixed-subject compare pairs are rejected like
// missing reports; tasks derive per subject with unbound kinds
// (medications, reminders) excluded and disclosed for non-self;
// grantee task views are read-only (actions stay owner-bound).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const OWNER = "user_ct_owner";
const CAREGIVER = "user_ct_caregiver";
const STRANGER = "user_ct_stranger";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let RetestReminder;
let VaultShare;
let Subscription;
let Organization;
let Membership;
let Profile;
let SubjectGrant;
let HealthTask;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_subject_ct");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: VaultShare } = await import("../../src/models/vaultShare.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Organization } = await import("../../src/models/organization.ts"));
  ({ default: Membership } = await import("../../src/models/membership.ts"));
  ({ default: Profile } = await import("../../src/models/profile.ts"));
  ({ default: SubjectGrant } = await import("../../src/models/subjectGrant.ts"));
  ({ default: HealthTask } = await import("../../src/models/healthTask.ts"));
  await connectDB();
  await Promise.all([
    Organization.init(),
    Membership.init(),
    Profile.init(),
    SubjectGrant.init(),
    HealthTask.init(),
    Medication.init(),
    RetestReminder.init(),
    VaultShare.init(),
  ]);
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

function labDoc(reportId, userId, profileId, value, extra = {}) {
  return {
    userId,
    profileId,
    reportId,
    test: "Glucose",
    canonicalName: "Glucose",
    value,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    refMin: 70,
    refMax: 100,
    flag: "normal",
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: "Glucose", value, unit: "mg/dL", refMin: 70, refMax: 100 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...extra,
  };
}

let childProfileId;
let childReport1Id;
let childReport2Id;
let selfReportId;
let childUncertainLabId;
let selfUncertainLabId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    RetestReminder.deleteMany({}),
    VaultShare.deleteMany({}),
    Profile.deleteMany({}),
    Organization.deleteMany({}),
    Membership.deleteMany({}),
    SubjectGrant.deleteMany({}),
    HealthTask.deleteMany({}),
  ]);
  process.env.FEATURE_FAMILY_VAULT = "true";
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

  const mkReport = (profileId, day, lab) =>
    Report.create({
      userId: OWNER,
      profileId,
      fileUrl: "https://example.invalid/r.pdf",
      summary: "s",
      ocr: "x",
      reportDate: new Date(day),
    }).then(async (report) => {
      await LabResult.create(labDoc(report._id, OWNER, profileId, lab.value, lab.extra));
      return report;
    });
  const child1 = await mkReport(child._id, "2026-03-01T00:00:00.000Z", {
    value: 100,
    extra: { valueGrounded: false },
  });
  const child2 = await mkReport(child._id, "2026-04-01T00:00:00.000Z", { value: 120 });
  const selfReport = await mkReport(null, "2026-02-01T00:00:00.000Z", {
    value: 95,
    extra: { valueGrounded: false },
  });
  childReport1Id = child1._id;
  childReport2Id = child2._id;
  selfReportId = selfReport._id;
  childUncertainLabId = (await LabResult.findOne({ reportId: child1._id }).lean())._id;
  selfUncertainLabId = (await LabResult.findOne({ reportId: selfReport._id }).lean())._id;

  await Medication.create({
    userId: OWNER,
    name: "PendingMed",
    source: "ocr",
    status: "pending",
    printedText: "PendingMed",
  });
  await RetestReminder.create({
    userId: OWNER,
    bundleId: "thyroid",
    analytes: ["Free T4"],
    intervalMonths: 6,
    enabled: true,
  });
  await VaultShare.create({
    reportId: child1._id,
    ownerId: OWNER,
    tokenHash: "b".repeat(64),
    expiresAt: new Date(Date.now() + 3 * 86_400_000),
  });
  await VaultShare.create({
    reportId: selfReport._id,
    ownerId: OWNER,
    tokenHash: "c".repeat(64),
    expiresAt: new Date(Date.now() + 3 * 86_400_000),
  });
  setSession(OWNER);
});

async function compare(userId, from, to, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/reports/compare/route.ts");
  const res = await GET(
    new Request(`http://localhost/api/reports/compare?from=${from}&to=${to}${query}`),
  );
  return { status: res.status, body: await res.json() };
}

async function listTasks(userId, query = "") {
  setSession(userId);
  const { GET } = await import("../../src/app/api/tasks/route.ts");
  const res = await GET(new Request(`http://localhost/api/tasks?bucket=all${query}`));
  return { status: res.status, body: await res.json() };
}

describe("subject-scoped compare (F01)", () => {
  test("child pair compares under child scope; self pair and mixed pairs deny", async () => {
    const ok = await compare(OWNER, childReport1Id, childReport2Id, `&profile=${childProfileId}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.olderId, String(childReport1Id));
    assert.equal(ok.body.subject.isSelf, false);
    const serialized = JSON.stringify(ok.body);
    assert.ok(serialized.includes("100") && serialized.includes("120"));

    assert.equal((await compare(OWNER, childReport1Id, childReport2Id)).status, 404);
    assert.equal(
      (await compare(OWNER, childReport1Id, selfReportId, `&profile=${childProfileId}`)).status,
      404,
      "mixed-subject pair rejected",
    );
  });

  test("grantee compares granted subject; stranger denies; flag off is legacy", async () => {
    const granted = await compare(
      CAREGIVER,
      childReport1Id,
      childReport2Id,
      `&profile=${childProfileId}`,
    );
    assert.equal(granted.status, 200);
    assert.equal(granted.body.subject.viaGrant, true);
    assert.equal(
      (await compare(STRANGER, childReport1Id, childReport2Id, `&profile=${childProfileId}`))
        .status,
      402,
    );

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await compare(OWNER, childReport1Id, selfReportId, `&profile=${childProfileId}`);
    assert.equal(legacy.status, 200, "flag off: legacy compare across own reports");
    process.env.FEATURE_FAMILY_VAULT = "true";
  });
});

describe("subject-scoped tasks (F01)", () => {
  test("derivation scopes by subject; unbound kinds disclosed-excluded for non-self", async () => {
    const self = await listTasks(OWNER);
    const selfKeys = new Set(self.body.tasks.map((t) => t.dedupeKey));
    assert.ok(selfKeys.has(`uncertain:${selfUncertainLabId}`));
    assert.ok(!selfKeys.has(`uncertain:${childUncertainLabId}`));
    assert.ok([...selfKeys].some((k) => k.startsWith("med-pending:")));
    assert.ok([...selfKeys].some((k) => k.startsWith("reminder-no-anchor:")));
    assert.deepEqual(self.body.coverage.excludedKinds, []);

    const child = await listTasks(OWNER, `&profile=${childProfileId}`);
    const childKeys = new Set(child.body.tasks.map((t) => t.dedupeKey));
    assert.ok(childKeys.has(`uncertain:${childUncertainLabId}`));
    assert.ok(!childKeys.has(`uncertain:${selfUncertainLabId}`));
    assert.ok(![...childKeys].some((k) => k.startsWith("med-pending:")));
    assert.ok(![...childKeys].some((k) => k.startsWith("reminder-no-anchor:")));
    assert.ok(
      [...childKeys].some((k) => k.startsWith("share-expiring:")),
      "child share task present",
    );
    // Medications/reminders are profile-scoped since F01 binding:
    // the seeded rows belong to self, so no child tasks derive —
    // via the subject filter, not a kind exclusion.
    assert.deepEqual(child.body.coverage.excludedKinds, []);
    const childTask = child.body.tasks.find(
      (t) => t.dedupeKey === `uncertain:${childUncertainLabId}`,
    );
    assert.equal(childTask.profileId, String(childProfileId));
  });

  test("grantee reads subject tasks but cannot act on them; owner actions persist", async () => {
    const granted = await listTasks(CAREGIVER, `&profile=${childProfileId}`);
    assert.equal(granted.status, 200);
    assert.equal(granted.body.subject.viaGrant, true);
    const task = granted.body.tasks.find((t) => t.dedupeKey === `uncertain:${childUncertainLabId}`);
    assert.ok(task);

    const { POST } = await import("../../src/app/api/tasks/[id]/actions/route.ts");
    setSession(CAREGIVER);
    const denied = await POST(
      new Request("http://localhost/api/tasks/x/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete" }),
      }),
      { params: Promise.resolve({ id: task.id }) },
    );
    assert.equal(denied.status, 404, "read grants never authorize task actions");

    setSession(OWNER);
    const done = await POST(
      new Request("http://localhost/api/tasks/x/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete" }),
      }),
      { params: Promise.resolve({ id: task.id }) },
    );
    assert.equal(done.status, 200);
    const after = await listTasks(OWNER, `&profile=${childProfileId}`);
    const persisted = after.body.tasks.find(
      (t) => t.dedupeKey === `uncertain:${childUncertainLabId}`,
    );
    assert.equal(persisted.status, "completed", "owner completion persists across re-derivation");
  });

  test("stranger denied; flag off derives the legacy unscoped set", async () => {
    assert.equal((await listTasks(STRANGER, `&profile=${childProfileId}`)).status, 404);

    delete process.env.FEATURE_FAMILY_VAULT;
    const legacy = await listTasks(OWNER, `&profile=${childProfileId}`);
    const keys = new Set(legacy.body.tasks.map((t) => t.dedupeKey));
    assert.ok(keys.has(`uncertain:${childUncertainLabId}`));
    assert.ok(keys.has(`uncertain:${selfUncertainLabId}`));
    assert.equal(legacy.body.subject.vaultEnabled ?? false, false);
    process.env.FEATURE_FAMILY_VAULT = "true";
  });
});
