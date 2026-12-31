// S01/S02 + D01 (reliability plan §5.5/§4.1): owner share list with
// management ids (never token material), selected-results and
// pinned-revision sharing policies, and single-report deletion with
// fencing, preview counts, and confirmed medicines kept.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_share_delete";

let mongod;
let connectDB;
let Report;
let LabResult;
let LabCorrection;
let Medication;
let VaultShare;
let Subscription;
let reportId;
let lab1Id;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_share_delete");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: LabCorrection } = await import("../../src/models/labCorrection.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: VaultShare } = await import("../../src/models/vaultShare.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
  setSession(USER);
  await Subscription.create({
    userId: USER,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function labDoc(overrides = {}) {
  return {
    userId: USER,
    reportId,
    test: "Hemoglobin",
    canonicalName: "Hemoglobin",
    value: 13,
    unit: "g/dL",
    ucumUnit: "g/dL",
    refMin: 12,
    refMax: 15,
    flag: "normal",
    date: new Date("2026-12-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: "Hemoglobin", value: 13, unit: "g/dL", refMin: 12, refMax: 15 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...overrides,
  };
}

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    LabCorrection.deleteMany({}),
    Medication.deleteMany({}),
    VaultShare.deleteMany({}),
  ]);
  const report = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/share.pdf",
    summary: "share report",
    ocr: "x",
    reportDate: new Date("2026-12-01T00:00:00.000Z"),
  });
  reportId = report._id;
  const l1 = await LabResult.create(labDoc());
  await LabResult.create(
    labDoc({
      test: "Platelets",
      canonicalName: "Platelets",
      value: 245,
      unit: "x10^3/uL",
      original: { test: "Platelets", value: 245, unit: "x10^3/uL" },
    }),
  );
  lab1Id = l1._id;
});

async function postShare(body) {
  const { POST } = await import("../../src/app/api/share/route.ts");
  return POST(
    new Request("http://localhost/api/share", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("sharing centre (S01/S02)", () => {
  test("create returns a management id; list shows status without token material", async () => {
    const created = await postShare({ reportId: String(reportId), expiresInDays: 7 });
    assert.equal(created.status, 200);
    const createdBody = await created.json();
    assert.ok(createdBody.id, "management id must be returned");
    assert.ok(createdBody.url.includes("/share/"));

    const { GET, DELETE } = await import("../../src/app/api/share/route.ts");
    const list = await (await GET()).json();
    assert.equal(list.shares.length, 1);
    assert.equal(list.shares[0].id, createdBody.id);
    assert.equal(list.shares[0].status, "active");
    assert.equal(list.shares[0].labSelection, "All results");
    assert.ok(!JSON.stringify(list).includes("tokenHash"));

    const revoked = await DELETE(
      new Request(`http://localhost/api/share?id=${createdBody.id}`, { method: "DELETE" }),
    );
    assert.equal(revoked.status, 200);
    const afterRevoke = await (await GET()).json();
    assert.equal(afterRevoke.shares[0].status, "revoked");
  });

  test("selected-results share exposes only the chosen rows; foreign lab ids are rejected", async () => {
    const bad = await postShare({
      reportId: String(reportId),
      labIds: [String(new mongoose.Types.ObjectId())],
    });
    assert.equal(bad.status, 400);

    const created = await postShare({ reportId: String(reportId), labIds: [String(lab1Id)] });
    assert.equal(created.status, 200);
    const { url } = await created.json();
    const token = url.split("/share/")[1];
    const { readPublicShare } = await import("../../src/lib/share.ts");
    const read = await readPublicShare(token);
    assert.ok(read);
    assert.equal(read.labs.length, 1);
    assert.equal(read.labs[0].canonicalName, "Hemoglobin");
  });

  test("pinned shares pause after a correction; live shares keep following", async () => {
    const pinnedRes = await postShare({
      reportId: String(reportId),
      revisionPolicy: "pinned",
    });
    const pinned = await pinnedRes.json();
    const liveRes = await postShare({ reportId: String(reportId) });
    const live = await liveRes.json();
    const { readPublicShare } = await import("../../src/lib/share.ts");
    assert.ok(await readPublicShare(pinned.url.split("/share/")[1], { recordView: false }));

    await Report.updateOne({ _id: reportId }, { $inc: { labsVersion: 1 } });
    assert.equal(
      await readPublicShare(pinned.url.split("/share/")[1], { recordView: false }),
      null,
    );
    assert.ok(await readPublicShare(live.url.split("/share/")[1], { recordView: false }));
  });
});

describe("single-report deletion (D01)", () => {
  test("preview counts, confirm gate, cascade keeps confirmed/manual medicines", async () => {
    await LabCorrection.create({
      userId: USER,
      reportId,
      labResultId: lab1Id,
      state: "committed",
      before: { value: 12, unit: "g/dL" },
      after: { value: 13, unit: "g/dL" },
    });
    const pendingMed = await Medication.create({
      userId: USER,
      reportId,
      name: "Pendingmed",
      status: "pending",
      source: "ocr",
      printedText: "Pendingmed",
    });
    const confirmedMed = await Medication.create({
      userId: USER,
      reportId,
      name: "Metformin",
      status: "active",
      source: "ocr",
      confirmedAt: new Date(),
    });
    const manualMed = await Medication.create({
      userId: USER,
      name: "Manualmed",
      status: "active",
      source: "manual",
    });
    const shareRes = await postShare({ reportId: String(reportId) });
    assert.equal(shareRes.status, 200);

    const { GET: preview } = await import("../../src/app/api/reports/[id]/delete-preview/route.ts");
    const previewRes = await preview(new Request("http://localhost/api"), {
      params: Promise.resolve({ id: String(reportId) }),
    });
    assert.equal(previewRes.status, 200);
    const { preview: counts } = await previewRes.json();
    assert.equal(counts.labs, 2);
    assert.equal(counts.corrections, 1);
    assert.equal(counts.activeShares, 1);
    assert.equal(counts.pendingMentions, 1);
    assert.equal(counts.confirmedMedicinesKept, 1);

    const { DELETE } = await import("../../src/app/api/reports/[id]/route.ts");
    const del = (body) =>
      DELETE(
        new Request("http://localhost/api", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: String(reportId) }) },
      );
    assert.equal((await del({})).status, 400);
    const done = await del({ confirm: "DELETE" });
    assert.equal(
      done.status,
      200,
      await done
        .clone()
        .text()
        .catch(() => ""),
    );

    assert.equal(await LabResult.countDocuments({ reportId }), 0);
    assert.equal(await LabCorrection.countDocuments({ reportId }), 0);
    assert.equal(await Medication.findById(pendingMed._id), null);
    assert.ok(await Medication.findById(confirmedMed._id), "confirmed medicines are kept");
    assert.ok(await Medication.findById(manualMed._id), "manual medicines are kept");
    const share = await VaultShare.findOne({ reportId });
    assert.ok(share.revokedAt, "shares revoked at fence time");
    assert.equal(await Report.findById(reportId), null);
  });

  test("a pre-fenced report resumes cleanup on retry instead of 404ing", async () => {
    await Report.updateOne({ _id: reportId }, { $set: { deletedAt: new Date() } });
    const { DELETE } = await import("../../src/app/api/reports/[id]/route.ts");
    const res = await DELETE(
      new Request("http://localhost/api", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE" }),
      }),
      { params: Promise.resolve({ id: String(reportId) }) },
    );
    assert.equal(res.status, 200);
    assert.equal(await Report.findById(reportId), null);
    assert.equal(await LabResult.countDocuments({ reportId }), 0);
  });
});
