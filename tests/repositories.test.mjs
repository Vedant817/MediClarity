import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  createTenantContext,
  TenantContextError,
  withTenantFilter,
  withTenantOwner,
} from "../src/server/repositories/context.ts";
import { createScopedCollection } from "../src/server/repositories/scoped.ts";
import {
  decryptPhiDocument,
  encryptPhiDocument,
  isCiphertext,
} from "../src/server/repositories/encryption-hooks.ts";
import { EnvelopeCrypto, InMemoryKeyRingStore, LocalKms } from "../src/server/crypto/index.ts";

function walkTs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("T2.2: no route or server action imports @/models/* directly", () => {
  const offenders = [];
  for (const dir of ["src/app", "src/actions"]) {
    for (const file of walkTs(dir)) {
      const content = readFileSync(file, "utf8");
      if (/from\s+["'](?:@\/|\.\.?\/)[^"']*models\//.test(content)) {
        offenders.push(file.replaceAll("\\", "/"));
      }
    }
  }
  assert.deepEqual(offenders, [], `Direct model imports found: ${offenders.join(", ")}`);
});

test("T2.2: createTenantContext rejects missing, empty, and whitespace userIds", () => {
  for (const bad of ["", "   ", null, undefined, 123]) {
    assert.throws(() => createTenantContext(bad), TenantContextError);
  }
  const ctx = createTenantContext("user_abc", { orgId: "org_1" });
  assert.equal(ctx.userId, "user_abc");
  assert.equal(ctx.orgId, "org_1");
  assert.equal(Object.isFrozen(ctx), true);
});

test("T2.2: withTenantFilter overrides caller-supplied owner and rejects $where", () => {
  const ctx = createTenantContext("user_owner");
  assert.deepEqual(withTenantFilter(ctx, "userId", { userId: "victim", status: "active" }), {
    userId: "user_owner",
    status: "active",
  });
  assert.deepEqual(withTenantFilter(ctx, "userId", { userId: { $ne: null } }), {
    userId: "user_owner",
  });
  assert.throws(() => withTenantFilter(ctx, "userId", { $where: "true" }), TenantContextError);
  assert.deepEqual(withTenantOwner(ctx, "patientId", { patientId: "victim", reason: "visit" }), {
    patientId: "user_owner",
    reason: "visit",
  });
});

test("T2.2: createScopedCollection guards find, update, delete, and prepends aggregate $match", () => {
  const calls = [];
  const fakeModel = {
    find: (f) => calls.push(["find", f]),
    findOne: (f) => calls.push(["findOne", f]),
    countDocuments: (f) => calls.push(["count", f]),
    exists: (f) => calls.push(["exists", f]),
    distinct: (field, f) => calls.push(["distinct", field, f]),
    create: (d) => calls.push(["create", d]),
    insertMany: (ds) => calls.push(["insertMany", ds]),
    updateOne: (f, u) => calls.push(["updateOne", f, u]),
    updateMany: (f, u) => calls.push(["updateMany", f, u]),
    findOneAndUpdate: (f, u) => calls.push(["findOneAndUpdate", f, u]),
    findOneAndDelete: (f) => calls.push(["findOneAndDelete", f]),
    deleteOne: (f) => calls.push(["deleteOne", f]),
    deleteMany: (f) => calls.push(["deleteMany", f]),
    aggregate: (p) => calls.push(["aggregate", p]),
  };

  const scoped = createScopedCollection(fakeModel, createTenantContext("user_a"), "userId");
  scoped.find({ userId: "user_b", flag: "high" });
  scoped.findById("507f1f77bcf86cd799439011");
  scoped.create({ userId: "user_b", test: "HbA1c" });
  scoped.updateOne(
    { _id: "1", userId: "user_b" },
    { $set: { userId: "user_b", summary: "ok" }, $unset: { userId: "" } },
  );
  scoped.aggregate([{ $group: { _id: "$flag", n: { $sum: 1 } } }]);

  assert.deepEqual(calls[0], ["find", { userId: "user_a", flag: "high" }]);
  assert.deepEqual(calls[1], ["findOne", { _id: "507f1f77bcf86cd799439011", userId: "user_a" }]);
  assert.deepEqual(calls[2], ["create", { userId: "user_a", test: "HbA1c" }]);
  assert.deepEqual(calls[3], [
    "updateOne",
    { _id: "1", userId: "user_a" },
    { $set: { summary: "ok" }, $unset: {} },
  ]);
  assert.deepEqual(calls[4], [
    "aggregate",
    [{ $match: { userId: "user_a" } }, { $group: { _id: "$flag", n: { $sum: 1 } } }],
  ]);
});

test("T2.4: encryptPhiDocument and decryptPhiDocument round-trip nested fields and preserve plaintext", async () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  try {
    const kms = new LocalKms({ masterKey: randomBytes(32), keyId: "local-test" });
    const crypto = new EnvelopeCrypto({ kms, keyRing: new InMemoryKeyRingStore() });
    const original = {
      userId: "user_1",
      value: 7.4,
      ocr: "HbA1c 7.4 % Ref 4.0-5.6",
      summary: "Sample summary",
      original: { test: "Glycated Hemoglobin" },
    };
    const encrypted = await encryptPhiDocument(crypto, "user_1", "reports", "doc_1", original, [
      "ocr",
      "summary",
      "original.test",
    ]);
    assert.equal(isCiphertext(encrypted.ocr), true);
    assert.equal(isCiphertext(encrypted.summary), true);
    assert.equal(isCiphertext(encrypted.original.test), true);
    assert.equal(encrypted.value, 7.4);
    assert.equal(encrypted.userId, "user_1");

    const decrypted = await decryptPhiDocument(crypto, "user_1", "reports", "doc_1", encrypted, [
      "ocr",
      "summary",
      "original.test",
    ]);
    assert.deepEqual(decrypted, original);

    await assert.rejects(() =>
      decryptPhiDocument(crypto, "user_2", "reports", "doc_1", encrypted, ["ocr"]),
    );
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});
