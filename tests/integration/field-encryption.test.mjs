import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

let mongod;
let connectDB;
let KeyRing;
let Report;
let CryptoError;
let EnvelopeCrypto;
let LocalKms;
let MongoKeyRingStore;
let ENCRYPTED_PHI_FIELDS;
let encryptPhiUpdate;
let isCiphertext;
let phiAad;
let tenantRepos;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_field_encryption");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: KeyRing } = await import("../../src/models/keyRing.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ CryptoError, EnvelopeCrypto, LocalKms, MongoKeyRingStore } =
    await import("../../src/server/crypto/index.ts"));
  ({ ENCRYPTED_PHI_FIELDS, encryptPhiUpdate, isCiphertext, phiAad, tenantRepos } =
    await import("../../src/server/repositories/index.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test("T2.4 live FieldTransform encrypts PHI in MongoDB, isolates tenants, and crypto-shreds cleanly", async () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  try {
    const kms = new LocalKms({ masterKey: randomBytes(32), keyId: "int-kek" });
    const keyRing = new MongoKeyRingStore(KeyRing);
    const crypto = new EnvelopeCrypto({ kms, keyRing });

    const userA = `enc_user_a_${Date.now()}`;
    const userB = `enc_user_b_${Date.now()}`;
    const reposA = tenantRepos(userA, { envelopeCrypto: crypto });
    const reposB = tenantRepos(userB, { envelopeCrypto: crypto });

    const created = await reposA.reports.create({
      ocr: "Hemoglobin 11.2 g/dL — Patient Asha Verma",
      summary: "Printed hemoglobin value is below the lab range.",
      fileUrl: "https://example.org/private/report.pdf",
    });

    // 1. Raw MongoDB bytes MUST contain ONLY `v1.` ciphertext — zero plaintext PHI.
    const raw = await Report.collection.findOne({ _id: created._id });
    assert.ok(raw, "raw report must exist in MongoDB");
    assert.equal(isCiphertext(raw.ocr), true);
    assert.equal(isCiphertext(raw.summary), true);
    assert.equal(isCiphertext(raw.fileUrl), true);
    assert.equal(String(raw.ocr).includes("Asha"), false);
    assert.equal(String(raw.summary).includes("hemoglobin"), false);

    // 2. Transparent decryption via `.lean()` and hydrated query chains.
    const leanRead = await reposA.reports
      .findById(created._id)
      .select({ ocr: 1, summary: 1, fileUrl: 1 })
      .lean();
    assert.equal(leanRead.ocr, "Hemoglobin 11.2 g/dL — Patient Asha Verma");
    assert.equal(leanRead.summary, "Printed hemoglobin value is below the lab range.");
    assert.equal(leanRead.fileUrl, "https://example.org/private/report.pdf");

    const hydratedList = await reposA.reports.find({ _id: created._id }).limit(1);
    assert.equal(hydratedList.length, 1);
    assert.equal(hydratedList[0].ocr, "Hemoglobin 11.2 g/dL — Patient Asha Verma");

    // 3. Cross-tenant isolation: Tenant B cannot query OR cryptographically decrypt A's ciphertext.
    const bRead = await reposB.reports.findById(created._id).lean();
    assert.equal(bRead, null);
    await assert.rejects(
      () => crypto.decrypt(userB, raw.ocr, phiAad(userB, "reports", "ocr", created._id.toString())),
      CryptoError,
    );

    // 4. `encryptPhiUpdate` encrypts `$set` fields with docId-bound AAD.
    const reportFields = ENCRYPTED_PHI_FIELDS.find((f) => f.collection === "reports").fields;
    const encryptedUpdate = await encryptPhiUpdate(
      crypto,
      userA,
      "reports",
      created._id.toString(),
      { $set: { summary: "Updated summary text." } },
      reportFields,
    );
    assert.equal(isCiphertext(encryptedUpdate.$set.summary), true);
    await reposA.reports.updateOne({ _id: created._id }, encryptedUpdate);
    const afterUpdate = await reposA.reports.findById(created._id).lean();
    assert.equal(afterUpdate.summary, "Updated summary text.");

    // 5. Legacy plaintext rows remain readable without breaking.
    const legacyInsert = await Report.collection.insertOne({
      userId: userA,
      ocr: "Legacy plaintext OCR",
      summary: "Legacy summary",
      labResults: [],
      visualizations: [],
    });
    const legacyRead = await reposA.reports.findById(legacyInsert.insertedId).lean();
    assert.equal(legacyRead.ocr, "Legacy plaintext OCR");

    // 6. Crypto-shredding destroys Tenant A's key so ciphertext is permanently unreadable.
    await crypto.shredTenant(userA);
    await assert.rejects(
      () => crypto.decrypt(userA, raw.ocr, phiAad(userA, "reports", "ocr", created._id.toString())),
      CryptoError,
    );
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});
