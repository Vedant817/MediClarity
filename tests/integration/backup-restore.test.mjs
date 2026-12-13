// Goal 7/7 backup/restore drill: dump -> wipe -> restore -> verify counts
// and a field value, plus checksum tamper detection.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

let mongod;
let connectDB;
let Report, backupDatabase, restoreDatabase;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_backup");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ backupDatabase, restoreDatabase } = await import("../../src/lib/backup.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

test("backup -> wipe -> restore round-trips documents", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mediclarity-backup-"));
  const report = await Report.create({
    userId: "user_backup",
    fileUrl: "https://example.invalid/r.pdf",
    summary: "drill summary",
    ocr: "drill ocr",
    reportDate: new Date("2026-01-15"),
  });

  const manifest = await backupDatabase(dir);
  assert.ok(manifest.collections.reports.count >= 1);
  assert.equal(typeof manifest.collections.reports.sha256, "string");

  await Report.deleteMany({ userId: "user_backup" });
  assert.equal(await Report.countDocuments({ userId: "user_backup" }), 0);

  const { restored } = await restoreDatabase(dir, { confirm: "RESTORE" });
  assert.ok(restored.reports >= 1);
  const back = await Report.findById(report._id).lean();
  assert.ok(back);
  assert.equal(back.summary, "drill summary");

  // Tamper detection: corrupt a dump file, restore must refuse.
  const file = join(dir, manifest.collections.reports.file);
  const original = await readFile(file);
  await writeFile(file, Buffer.from("tampered"));
  await assert.rejects(restoreDatabase(dir, { confirm: "RESTORE" }), /checksum mismatch/);
  await writeFile(file, original);

  // Confirmation token is mandatory.
  await assert.rejects(restoreDatabase(dir, { confirm: "yes" }), /RESTORE/);
});
