// T2.3 — Envelope encryption, KMS abstraction, KeyRing, blind indexes, cache, and latency benchmark.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { test } from "node:test";

import {
  AwsKms,
  CryptoError,
  DekCache,
  EnvelopeCrypto,
  InMemoryKeyRingStore,
  LocalKms,
  MAX_DEK_CACHE_TTL_MS,
  MongoKeyRingStore,
  VaultTransitKms,
  blindIndex,
  buildAad,
  constantTimeEqual,
  createKmsFromEnv,
  decryptAes256Gcm,
  encryptAes256Gcm,
  formatCiphertext,
  normalizeBlindIndexInput,
  parseCiphertext,
} from "../src/server/crypto/index.ts";

const MASTER_KEY_HEX = Buffer.from(Array.from({ length: 32 }, (_, i) => (i % 16) * 17)).toString(
  "hex",
);

const AAD_A = {
  orgId: "tenant-a",
  collection: "reports",
  field: "ocr",
  docId: "rep_001",
  schemaVersion: 1,
};

const AAD_B = {
  orgId: "tenant-b",
  collection: "reports",
  field: "ocr",
  docId: "rep_001",
  schemaVersion: 1,
};

function makeHarness(options = {}) {
  let time = options.startTime ?? 1_700_000_000_000;
  const now = () => time;
  const kms = new LocalKms({
    masterKey: options.masterKey ?? MASTER_KEY_HEX,
    keyId: options.keyId ?? "local-test-v1",
    nodeEnv: "test",
  });
  const keyRing = new InMemoryKeyRingStore();
  const cache = new DekCache({
    ttlMs: options.ttlMs ?? MAX_DEK_CACHE_TTL_MS,
    maxEntries: options.maxEntries ?? 64,
    now,
  });
  const crypto = new EnvelopeCrypto({ kms, keyRing, cache, now });
  return {
    crypto,
    kms,
    keyRing,
    cache,
    advance(ms) {
      time += ms;
    },
  };
}

function flipBase64UrlByte(segment, byteIndex = 0) {
  const buf = Buffer.from(segment, "base64url");
  buf[byteIndex] ^= 0x01;
  return buf.toString("base64url");
}

function withEnv(vars, fn) {
  const previous = new Map();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = () => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

test("known AES-256-GCM test vectors (NIST SP 800-38D style + deterministic format)", () => {
  // Known answer test: NIST SP 800-38D Test Case 16 (256-bit key, 96-bit IV, plaintext + AAD).
  const key = Buffer.from(
    "feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308",
    "hex",
  );
  const nonce = Buffer.from("cafebabefacedbaddecaf888", "hex");
  const plaintext = Buffer.from(
    "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72" +
      "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
    "hex",
  );
  const aad = Buffer.from("feedfacedeadbeeffeedfacedeadbeefabaddad2", "hex");

  const expectedCt =
    "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa" +
    "8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662";
  const expectedTag = "76fc6ece0f4e1768cddf8853bb2d551b";

  const out = encryptAes256Gcm({ key, nonce, plaintext, aad });
  assert.equal(out.ciphertext.toString("hex"), expectedCt);
  assert.equal(out.tag.toString("hex"), expectedTag);

  const dec = decryptAes256Gcm({
    key,
    nonce,
    ciphertext: out.ciphertext,
    tag: out.tag,
    aad,
  });
  assert.deepEqual(dec, plaintext);

  // Deterministic MediClarity AAD + ciphertext formatting check.
  const mcAad = buildAad(AAD_A);
  assert.equal(mcAad, "tenant-a|reports|ocr|rep_001|1");
  const encoded = formatCiphertext({
    kekId: "arn:aws:kms:ap-south-1:123456789012:key/test-id",
    dekVersion: 3,
    nonce,
    ciphertext: out.ciphertext,
    tag: out.tag,
  });
  const parsed = parseCiphertext(encoded);
  assert.equal(parsed.version, "v1");
  assert.equal(parsed.kekId, "arn:aws:kms:ap-south-1:123456789012:key/test-id");
  assert.equal(parsed.dekVersion, 3);
  assert.deepEqual(parsed.nonce, nonce);
  assert.deepEqual(parsed.ciphertext, out.ciphertext);
  assert.deepEqual(parsed.tag, out.tag);
});

test("AAD rejects empty fields, delimiters, control chars, and invalid schemaVersion", () => {
  assert.throws(() => buildAad({ ...AAD_A, orgId: "" }), /INVALID_AAD|non-empty/);
  assert.throws(() => buildAad({ ...AAD_A, docId: "a|b" }), /delimiter/);
  assert.throws(() => buildAad({ ...AAD_A, field: "a\0b" }), /delimiter/);
  assert.throws(() => buildAad({ ...AAD_A, collection: "a\nb" }), /delimiter/);
  assert.throws(() => buildAad({ ...AAD_A, schemaVersion: 0 }), /positive safe integer/);
  assert.throws(() => buildAad({ ...AAD_A, schemaVersion: 1.5 }), /positive safe integer/);
});

test("encrypt/decrypt round-trip handles UTF-8, empty string, and generates unique nonces", async () => {
  const { crypto } = makeHarness();
  const sample = "HbA1c: 6.1% — ध्यान दें (patient note)";
  const ct1 = await crypto.encrypt("tenant-a", sample, AAD_A);
  const ct2 = await crypto.encrypt("tenant-a", sample, AAD_A);
  assert.notEqual(ct1, ct2);
  assert.notEqual(
    parseCiphertext(ct1).nonce.toString("hex"),
    parseCiphertext(ct2).nonce.toString("hex"),
  );

  assert.equal(await crypto.decryptString("tenant-a", ct1, AAD_A), sample);
  assert.equal(await crypto.decryptString("tenant-a", ct2, AAD_A), sample);

  const emptyCt = await crypto.encrypt("tenant-a", "", AAD_A);
  assert.equal(await crypto.decryptString("tenant-a", emptyCt, AAD_A), "");
  assert.equal(parseCiphertext(emptyCt).ciphertext.byteLength, 0);
});

test("tampering with ct, tag, nonce, AAD, kekId, or dekVersion always throws", async () => {
  const { crypto, cache } = makeHarness();
  const encoded = await crypto.encrypt("tenant-a", "Sensitive OCR markdown line", AAD_A);
  const parts = encoded.split(".");
  assert.equal(parts.length, 6);
  assert.equal(parts[0], "v1");

  // Flip bit in ciphertext.
  const badCt = [...parts];
  badCt[4] = flipBase64UrlByte(parts[4], 2);
  await assert.rejects(
    () => crypto.decrypt("tenant-a", badCt.join("."), AAD_A),
    (err) => err instanceof CryptoError && err.code === "DECRYPT_FAILED",
  );

  // Flip bit in auth tag.
  const badTag = [...parts];
  badTag[5] = flipBase64UrlByte(parts[5], 0);
  await assert.rejects(
    () => crypto.decrypt("tenant-a", badTag.join("."), AAD_A),
    (err) => err instanceof CryptoError && err.code === "DECRYPT_FAILED",
  );

  // Flip bit in nonce.
  const badNonce = [...parts];
  badNonce[3] = flipBase64UrlByte(parts[3], 1);
  await assert.rejects(
    () => crypto.decrypt("tenant-a", badNonce.join("."), AAD_A),
    (err) => err instanceof CryptoError && err.code === "DECRYPT_FAILED",
  );

  // Flip each AAD component.
  for (const mutated of [
    { ...AAD_A, collection: "medications" },
    { ...AAD_A, field: "summary" },
    { ...AAD_A, docId: "rep_002" },
    { ...AAD_A, schemaVersion: 2 },
  ]) {
    await assert.rejects(
      () => crypto.decrypt("tenant-a", encoded, mutated),
      (err) => err instanceof CryptoError && err.code === "DECRYPT_FAILED",
    );
  }

  // Tamper kekId on warm cache AND cold cache.
  const badKek = [...parts];
  badKek[1] = flipBase64UrlByte(parts[1], 0);
  await assert.rejects(
    () => crypto.decrypt("tenant-a", badKek.join("."), AAD_A),
    (err) => err instanceof CryptoError && err.code === "KEK_MISMATCH",
  );
  cache.clear();
  await assert.rejects(
    () => crypto.decrypt("tenant-a", badKek.join("."), AAD_A),
    (err) => err instanceof CryptoError && err.code === "KEK_MISMATCH",
  );

  // Tamper dekVersion to non-existent version, then to rotated v2 key.
  const badVersionMissing = [...parts];
  badVersionMissing[2] = "9";
  await assert.rejects(
    () => crypto.decrypt("tenant-a", badVersionMissing.join("."), AAD_A),
    (err) => err instanceof CryptoError && err.code === "KEY_NOT_FOUND",
  );

  await crypto.rotateDek("tenant-a");
  const badVersionExisting = [...parts];
  badVersionExisting[2] = "2";
  await assert.rejects(
    () => crypto.decrypt("tenant-a", badVersionExisting.join("."), AAD_A),
    (err) => err instanceof CryptoError && err.code === "DECRYPT_FAILED",
  );
});

test("strict ciphertext parser rejects malformed segments, nonce length, tag length, non-canonical base64url", () => {
  const nonce = randomBytes(12).toString("base64url");
  const ct = Buffer.from("abc").toString("base64url");
  const tag = randomBytes(16).toString("base64url");
  const kek = Buffer.from("local-test-v1", "utf8").toString("base64url");

  assert.throws(() => parseCiphertext(""), /Ciphertext/);
  assert.throws(() => parseCiphertext(`v2.${kek}.1.${nonce}.${ct}.${tag}`), /Unsupported/);
  assert.throws(() => parseCiphertext(`v1.${kek}.1.${nonce}.${ct}`), /exactly 6/);
  assert.throws(() => parseCiphertext(`v1.${kek}.1.${nonce}.${ct}.${tag}.extra`), /exactly 6/);
  assert.throws(() => parseCiphertext(`v1..1.${nonce}.${ct}.${tag}`), /Missing kekId/);
  assert.throws(() => parseCiphertext(`v1.${kek}.0.${nonce}.${ct}.${tag}`), /dekVersion/);
  assert.throws(() => parseCiphertext(`v1.${kek}.01.${nonce}.${ct}.${tag}`), /dekVersion/);
  assert.throws(() => parseCiphertext(`v1.${kek}.-1.${nonce}.${ct}.${tag}`), /dekVersion/);
  // Wrong nonce length (11 bytes) and wrong tag length (15 bytes).
  assert.throws(
    () => parseCiphertext(`v1.${kek}.1.${randomBytes(11).toString("base64url")}.${ct}.${tag}`),
    /nonce length/,
  );
  assert.throws(
    () => parseCiphertext(`v1.${kek}.1.${nonce}.${ct}.${randomBytes(15).toString("base64url")}`),
    /tag length/,
  );
  // Padding '=' and non-canonical trailing bits ('B' instead of 'A' for 1-byte buffer 0x00).
  assert.throws(() => parseCiphertext(`v1.${kek}.1.${nonce}.${ct}=.${tag}`), /base64url/);
  assert.throws(() => parseCiphertext(`v1.${kek}.1.${nonce}.AB.${tag}`), /Non-canonical/);
});

test("cross-tenant decryption fails even when tenants share the same KMS", async () => {
  const { crypto } = makeHarness();
  const ctA = await crypto.encrypt("tenant-a", "tenant-a secret", AAD_A);
  // Create a key for tenant-b too so both missing-key and wrong-key cases are tested.
  await crypto.encrypt("tenant-b", "tenant-b secret", AAD_B);

  await assert.rejects(
    () => crypto.decrypt("tenant-b", ctA, AAD_B),
    (err) => err instanceof CryptoError && err.code === "DECRYPT_FAILED",
  );
  await assert.rejects(
    () => crypto.decrypt("tenant-b", ctA, AAD_A),
    (err) => err instanceof CryptoError && err.code === "TENANT_MISMATCH",
  );
  await assert.rejects(
    () => crypto.encrypt("tenant-a", "oops", AAD_B),
    (err) => err instanceof CryptoError && err.code === "TENANT_MISMATCH",
  );
});

test("DEK rotation round-trip keeps old ciphertexts readable and supports lazy re-encryption", async () => {
  const { crypto, keyRing } = makeHarness();
  const ctV1 = await crypto.encrypt("tenant-a", "legacy record", AAD_A);
  assert.equal(parseCiphertext(ctV1).dekVersion, 1);
  assert.equal(await crypto.isCurrentVersion(ctV1, "tenant-a"), true);

  const v2Entry = await crypto.rotateDek("tenant-a");
  assert.equal(v2Entry.dekVersion, 2);
  assert.equal(v2Entry.status, "active");

  const entries = await keyRing.listTenant("tenant-a");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].dekVersion, 2);
  assert.equal(entries[0].status, "active");
  assert.equal(entries[1].dekVersion, 1);
  assert.equal(entries[1].status, "retired");
  assert.ok(entries[1].rotatedAt instanceof Date);

  // Old v1 ciphertext still decrypts, but isCurrentVersion reports false.
  assert.equal(await crypto.isCurrentVersion(ctV1, "tenant-a"), false);
  assert.equal(await crypto.decryptString("tenant-a", ctV1, AAD_A), "legacy record");

  // Re-encrypting yields v2; running again is a no-op.
  const migrated = await crypto.reencryptIfStale("tenant-a", ctV1, AAD_A);
  assert.equal(migrated.rotated, true);
  assert.equal(parseCiphertext(migrated.ciphertext).dekVersion, 2);
  assert.equal(await crypto.isCurrentVersion(migrated.ciphertext, "tenant-a"), true);
  assert.equal(await crypto.decryptString("tenant-a", migrated.ciphertext, AAD_A), "legacy record");

  const noop = await crypto.reencryptIfStale("tenant-a", migrated.ciphertext, AAD_A);
  assert.equal(noop.rotated, false);
  assert.equal(noop.ciphertext, migrated.ciphertext);

  // Blind index key derived from v1 stays stable after rotating to v2.
  const biKeyBeforeV2Check = await crypto.deriveBlindIndexKey("tenant-a", 1);
  const biKeyAfterRotate = await crypto.deriveBlindIndexKey("tenant-a", 1);
  assert.deepEqual(biKeyBeforeV2Check, biKeyAfterRotate);
});

test("crypto-shredding deletes KeyRing rows, evicts cache, and leaves other tenants intact", async () => {
  const { crypto, keyRing, cache } = makeHarness();
  const ctA = await crypto.encrypt("tenant-a", "erase me", AAD_A);
  await crypto.rotateDek("tenant-a");
  const ctA2 = await crypto.encrypt("tenant-a", "erase me too", AAD_A);
  const ctB = await crypto.encrypt("tenant-b", "keep me", AAD_B);

  assert.ok(cache.size >= 3);
  const { deletedCount } = await crypto.shredTenant("tenant-a");
  assert.equal(deletedCount, 2);
  assert.equal(cache.size, 1);
  assert.deepEqual(await keyRing.listTenant("tenant-a"), []);

  await assert.rejects(
    () => crypto.decrypt("tenant-a", ctA, AAD_A),
    (err) => err instanceof CryptoError && err.code === "KEY_NOT_FOUND",
  );
  await assert.rejects(
    () => crypto.decrypt("tenant-a", ctA2, AAD_A),
    (err) => err instanceof CryptoError && err.code === "KEY_NOT_FOUND",
  );
  assert.equal(await crypto.isCurrentVersion(ctA2, "tenant-a"), false);
  // Tenant B is unaffected.
  assert.equal(await crypto.decryptString("tenant-b", ctB, AAD_B), "keep me");
});

test("LocalKms refuses production at construction and during wrap/unwrap", async () => {
  await withEnv({ NODE_ENV: "production", LOCAL_KMS_MASTER_KEY: MASTER_KEY_HEX }, async () => {
    assert.throws(
      () => new LocalKms({ masterKey: MASTER_KEY_HEX, nodeEnv: "test" }),
      (err) => err instanceof CryptoError && err.code === "PRODUCTION_REFUSED",
    );
    assert.throws(
      () => createKmsFromEnv({ provider: undefined }),
      (err) => err instanceof CryptoError && err.code === "KMS_CONFIG_ERROR",
    );
  });

  // Explicit nodeEnv: "production" also refuses even if global env is test.
  assert.throws(
    () => new LocalKms({ masterKey: MASTER_KEY_HEX, nodeEnv: "production" }),
    (err) => err instanceof CryptoError && err.code === "PRODUCTION_REFUSED",
  );

  // Constructed in test mode, then NODE_ENV flips to production before wrap/unwrap.
  const kms = new LocalKms({ masterKey: MASTER_KEY_HEX });
  const dek = randomBytes(32);
  const wrapped = await kms.wrap(dek, { orgId: "tenant-a", dekVersion: 1 });
  await withEnv({ NODE_ENV: "production" }, async () => {
    await assert.rejects(
      () => kms.wrap(dek, { orgId: "tenant-a", dekVersion: 1 }),
      (err) => err instanceof CryptoError && err.code === "PRODUCTION_REFUSED",
    );
    await assert.rejects(
      () => kms.unwrap(wrapped, kms.keyId, { orgId: "tenant-a", dekVersion: 1 }),
      (err) => err instanceof CryptoError && err.code === "PRODUCTION_REFUSED",
    );
  });

  // Invalid master key lengths and non-canonical encodings are rejected.
  assert.throws(
    () => new LocalKms({ masterKey: "too-short" }),
    (err) => err instanceof CryptoError && err.code === "INVALID_MASTER_KEY",
  );
  assert.throws(
    () => new LocalKms({ masterKey: randomBytes(16) }),
    (err) => err instanceof CryptoError && err.code === "INVALID_MASTER_KEY",
  );
  assert.throws(
    () => new LocalKms({ masterKey: "A".repeat(42) + "B" }),
    (err) => err instanceof CryptoError && err.code === "INVALID_MASTER_KEY",
  );
});

test("VaultTransitKms HTTP contract, derived context, timeout, and error redaction", async () => {
  const calls = [];
  const stored = new Map();
  const secretToken = "hvs.super-secret-vault-token-value";

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["X-Vault-Token"], secretToken);
    assert.equal(init.headers["X-Vault-Namespace"], "mediclarity");
    assert.ok(init.signal instanceof AbortSignal);

    const body = JSON.parse(init.body);
    if (url.endsWith("/v1/transit/encrypt/mc%2Fkek")) {
      const ct = `vault:v1:${body.plaintext}`;
      stored.set(ct, { plaintext: body.plaintext, context: body.context });
      return new Response(JSON.stringify({ data: { ciphertext: ct } }), { status: 200 });
    }
    if (url.endsWith("/v1/transit/decrypt/mc%2Fkek")) {
      const row = stored.get(body.ciphertext);
      assert.equal(body.context, row.context);
      return new Response(JSON.stringify({ data: { plaintext: row.plaintext } }), { status: 200 });
    }
    return new Response("unexpected", { status: 404 });
  };

  const kms = new VaultTransitKms({
    addr: "https://vault.internal:8200/",
    token: secretToken,
    keyName: "mc/kek",
    namespace: "mediclarity",
    useDerivedContext: true,
    timeoutMs: 2000,
    fetchImpl: mockFetch,
  });

  const dek = randomBytes(32);
  const ctx = { orgId: "tenant-a", dekVersion: 1, purpose: "dek" };
  const wrapped = await kms.wrap(dek, ctx);
  assert.ok(wrapped.startsWith("vault:v1:"));
  const unwrapped = await kms.unwrap(wrapped, kms.keyId, ctx);
  assert.deepEqual(Buffer.from(unwrapped), dek);
  assert.equal(calls.length, 2);
  assert.ok(JSON.parse(calls[0].init.body).context);

  // Default (useDerivedContext: false) omits `context`.
  const noCtxBodies = [];
  const noCtxKms = new VaultTransitKms({
    addr: "https://vault.internal:8200",
    token: secretToken,
    keyName: "plain-kek",
    fetchImpl: async (_url, init) => {
      noCtxBodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ data: { ciphertext: "vault:v1:opaque" } }), {
        status: 200,
      });
    },
  });
  await noCtxKms.wrap(dek, ctx);
  assert.equal("context" in noCtxBodies[0], false);

  // Errors never leak token or response body.
  const failingKms = new VaultTransitKms({
    addr: "https://vault.internal:8200",
    token: secretToken,
    keyName: "mc-kek",
    fetchImpl: async () => new Response(`denied ${secretToken}`, { status: 403 }),
  });
  await assert.rejects(
    () => failingKms.wrap(dek, ctx),
    (err) => {
      assert.ok(err instanceof CryptoError && err.code === "KMS_ERROR");
      assert.ok(!err.message.includes(secretToken));
      assert.match(err.message, /403/);
      return true;
    },
  );

  // Network/timeout errors map to CryptoError("KMS_ERROR").
  const abortingKms = new VaultTransitKms({
    addr: "https://vault.internal:8200",
    token: secretToken,
    keyName: "mc-kek",
    fetchImpl: async () => {
      throw new Error(`socket failed ${secretToken}`);
    },
  });
  await assert.rejects(
    () => abortingKms.wrap(dek, ctx),
    (err) =>
      err instanceof CryptoError && err.code === "KMS_ERROR" && !err.message.includes(secretToken),
  );

  // Production refuses plain http:// Vault address.
  withEnv({ NODE_ENV: "production" }, () => {
    assert.throws(
      () =>
        new VaultTransitKms({
          addr: "http://vault.internal:8200",
          token: secretToken,
          keyName: "mc-kek",
          fetchImpl: mockFetch,
        }),
      (err) => err instanceof CryptoError && err.code === "KMS_CONFIG_ERROR",
    );
  });

  // kekId mismatch rejected before calling fetch.
  await assert.rejects(
    () => kms.unwrap(wrapped, "vault-other", ctx),
    (err) => err instanceof CryptoError && err.code === "KEK_MISMATCH",
  );
});

test("AwsKms adapter delegates cleanly and integrates with createKmsFromEnv", async () => {
  const seen = [];
  const fakeAwsClient = {
    async encrypt(input) {
      seen.push({ op: "encrypt", input });
      return { CiphertextBlob: Buffer.from(input.Plaintext).reverse() };
    },
    async decrypt(input) {
      seen.push({ op: "decrypt", input });
      return { Plaintext: Buffer.from(input.CiphertextBlob).reverse() };
    },
  };

  await withEnv(
    {
      KMS_PROVIDER: "aws",
      AWS_KMS_KEY_ID: "arn:aws:kms:ap-south-1:111122223333:key/abc-123",
      AWS_KMS_REGION: "ap-south-1",
    },
    async () => {
      assert.throws(
        () => createKmsFromEnv(),
        (err) => err instanceof CryptoError && err.code === "KMS_CONFIG_ERROR",
      );
      const kms = createKmsFromEnv({ awsClient: fakeAwsClient });
      assert.ok(kms instanceof AwsKms);
      assert.equal(kms.region, "ap-south-1");

      const dek = randomBytes(32);
      const wrapped = await kms.wrap(dek, { orgId: "tenant-a", dekVersion: 1 });
      assert.ok(wrapped.startsWith("aws-kms-v1."));
      const unwrapped = await kms.unwrap(wrapped, kms.keyId, { orgId: "tenant-a", dekVersion: 1 });
      assert.deepEqual(Buffer.from(unwrapped), dek);
      assert.equal(seen[0].input.EncryptionContext.orgId, "tenant-a");
      assert.equal(seen[1].input.EncryptionContext.dekVersion, "1");

      await assert.rejects(
        () => kms.unwrap(wrapped, "wrong-key-id"),
        (err) => err instanceof CryptoError && err.code === "KEK_MISMATCH",
      );
    },
  );
});

test("MongoKeyRingStore inserts new active version before retiring old ones and handles conflicts", async () => {
  const ops = [];
  const docs = [];
  const chain = (value) => ({
    sort() {
      return this;
    },
    async lean() {
      return value;
    },
  });
  const stubModel = {
    findOne(filter) {
      const matches = docs
        .filter((d) => Object.entries(filter).every(([k, v]) => d[k] === v))
        .sort((a, b) => b.dekVersion - a.dekVersion);
      return chain(matches[0] ?? null);
    },
    find(filter) {
      return chain(
        docs
          .filter((d) => d.tenantId === filter.tenantId)
          .sort((a, b) => b.dekVersion - a.dekVersion),
      );
    },
    async create(doc) {
      ops.push("create:" + doc.dekVersion);
      if (docs.some((d) => d.tenantId === doc.tenantId && d.dekVersion === doc.dekVersion)) {
        const err = new Error("duplicate key");
        err.code = 11000;
        throw err;
      }
      docs.push(doc);
      return doc;
    },
    async updateMany(filter, update) {
      ops.push("retire:<" + filter.dekVersion.$lt);
      let modifiedCount = 0;
      for (const d of docs) {
        if (
          d.tenantId === filter.tenantId &&
          d.status === filter.status &&
          d.dekVersion < filter.dekVersion.$lt
        ) {
          d.status = update.$set.status;
          d.rotatedAt = update.$set.rotatedAt;
          modifiedCount += 1;
        }
      }
      return { modifiedCount };
    },
    async deleteMany(filter) {
      const before = docs.length;
      for (let i = docs.length - 1; i >= 0; i -= 1) {
        if (docs[i].tenantId === filter.tenantId) docs.splice(i, 1);
      }
      return { deletedCount: before - docs.length };
    },
  };

  const store = new MongoKeyRingStore(stubModel);
  const t1 = new Date("2026-12-26T00:00:00.000Z");
  await store.insertActiveVersion({
    tenantId: "tenant-m",
    dekVersion: 1,
    kekId: "local-v1",
    wrappedDek: "wrap-1",
    algorithm: "aes-256-gcm",
    createdAt: t1,
  });
  await assert.rejects(
    () =>
      store.insertActiveVersion({
        tenantId: "tenant-m",
        dekVersion: 1,
        kekId: "local-v1",
        wrappedDek: "wrap-dup",
        algorithm: "aes-256-gcm",
        createdAt: t1,
      }),
    (err) => err instanceof CryptoError && err.code === "VERSION_CONFLICT",
  );
  await store.insertActiveVersion({
    tenantId: "tenant-m",
    dekVersion: 2,
    kekId: "local-v1",
    wrappedDek: "wrap-2",
    algorithm: "aes-256-gcm",
    createdAt: new Date(t1.getTime() + 1000),
  });

  // Verify insert-before-retire ordering (no zero-active window).
  assert.deepEqual(ops, ["create:1", "retire:<1", "create:1", "create:2", "retire:<2"]);
  assert.equal((await store.getActive("tenant-m"))?.dekVersion, 2);
  assert.equal((await store.getVersion("tenant-m", 1))?.status, "retired");
  assert.equal(await store.deleteTenant("tenant-m"), 2);
  assert.equal(await store.getActive("tenant-m"), null);
});

test("blindIndex normalizes inputs, enforces domain separation, and constantTimeEqual handles all inputs", () => {
  const keyA = randomBytes(32);
  const keyB = randomBytes(32);

  assert.equal(normalizeBlindIndexInput("  Cafe\u0301@Example.COM \t"), "caf\u00e9@example.com");
  const h1 = blindIndex(keyA, "  Alice@Example.COM ");
  const h2 = blindIndex(keyA, "alice@example.com");
  assert.equal(h1, h2);
  assert.match(h1, /^[0-9a-f]{64}$/);

  // Domain separation and per-tenant key separation.
  assert.notEqual(
    blindIndex(keyA, "alice@example.com", "email"),
    blindIndex(keyA, "alice@example.com", "phone"),
  );
  assert.notEqual(blindIndex(keyA, "alice@example.com"), blindIndex(keyB, "alice@example.com"));
  assert.throws(
    () => blindIndex(randomBytes(16), "alice@example.com"),
    (err) => err instanceof CryptoError && err.code === "INVALID_KEY",
  );

  // Constant-time compare handles equal, unequal, and unequal-length strings/buffers.
  assert.equal(constantTimeEqual(h1, h2), true);
  assert.equal(constantTimeEqual(h1, h1.slice(0, 63) + (h1.endsWith("0") ? "1" : "0")), false);
  assert.equal(constantTimeEqual("short", "much-longer-string"), false);
  assert.equal(constantTimeEqual(Buffer.from([1, 2, 3]), Buffer.from([1, 2, 3])), true);
  assert.equal(constantTimeEqual(Buffer.from([1, 2]), Buffer.from([1, 2, 3])), false);
});

test("DekCache enforces max 5-minute TTL, expiry, LRU eviction, tenant invalidation, and copy isolation", async () => {
  assert.throws(() => new DekCache({ ttlMs: MAX_DEK_CACHE_TTL_MS + 1 }), /TTL/);
  assert.throws(() => new DekCache({ ttlMs: 0 }), /TTL/);
  assert.throws(() => new DekCache({ maxEntries: 0 }), /maxEntries/);

  let nowMs = 1_000;
  const cache = new DekCache({ ttlMs: 1_000, maxEntries: 2, now: () => nowMs });
  const k1 = randomBytes(32);
  const k2 = randomBytes(32);
  const k3 = randomBytes(32);

  cache.set("t1", 1, "kek-1", k1);
  cache.set("t2", 1, "kek-1", k2);
  // Touch t1 so t2 becomes LRU.
  const copy = cache.get("t1", 1);
  assert.ok(copy);
  assert.deepEqual(copy.dek, k1);
  // Mutating caller copy must not corrupt cached DEK.
  copy.dek.fill(0xff);
  assert.deepEqual(cache.get("t1", 1)?.dek, k1);

  cache.set("t3", 1, "kek-1", k3);
  assert.equal(cache.size, 2);
  assert.equal(cache.get("t2", 1), null);
  assert.ok(cache.get("t1", 1));
  assert.ok(cache.get("t3", 1));

  // Advance clock past TTL -> entry expires.
  nowMs += 1_000;
  assert.equal(cache.get("t1", 1), null);
  assert.equal(cache.get("t3", 1), null);
  assert.equal(cache.size, 0);

  // Integration check: EnvelopeCrypto re-unwraps from KMS after TTL expiry.
  let unwraps = 0;
  const baseKms = new LocalKms({ masterKey: MASTER_KEY_HEX });
  const countingKms = {
    keyId: baseKms.keyId,
    wrap: (dek, ctx) => baseKms.wrap(dek, ctx),
    unwrap: (wrapped, kekId, ctx) => {
      unwraps += 1;
      return baseKms.unwrap(wrapped, kekId, ctx);
    },
  };
  let envNow = 10_000;
  const envCrypto = new EnvelopeCrypto({
    kms: countingKms,
    keyRing: new InMemoryKeyRingStore(),
    maxCacheTtlMs: 500,
    now: () => envNow,
  });
  const ct = await envCrypto.encrypt("tenant-a", "hello", AAD_A);
  assert.equal(await envCrypto.decryptString("tenant-a", ct, AAD_A), "hello");
  assert.equal(unwraps, 0);
  envNow += 500;
  assert.equal(await envCrypto.decryptString("tenant-a", ct, AAD_A), "hello");
  assert.equal(unwraps, 1);

  // clear() evicts everything.
  cache.set("t1", 1, "kek-1", k1);
  cache.clear();
  assert.equal(cache.size, 0);
});

test("10 KB encrypt+decrypt micro-benchmark records latency (target < 1 ms)", async (t) => {
  const { crypto } = makeHarness();
  const payload = randomBytes(10 * 1024);

  // Warm up DEK cache and V8 JIT.
  for (let i = 0; i < 20; i += 1) {
    const ct = await crypto.encrypt("tenant-a", payload, AAD_A);
    await crypto.decrypt("tenant-a", ct, AAD_A);
  }

  const iterations = 500;
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    const ct = await crypto.encrypt("tenant-a", payload, AAD_A);
    const out = await crypto.decrypt("tenant-a", ct, AAD_A);
    const elapsed = performance.now() - start;
    assert.equal(out.byteLength, payload.byteLength);
    samples.push(elapsed);
  }

  samples.sort((a, b) => a - b);
  const mean = samples.reduce((sum, v) => sum + v, 0) / samples.length;
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.floor(samples.length * 0.95)];

  t.diagnostic(
    `10 KB encrypt+decrypt (warm cache, n=${iterations}): mean=${mean.toFixed(4)}ms median=${median.toFixed(4)}ms p95=${p95.toFixed(4)}ms`,
  );
  assert.ok(Number.isFinite(median) && median > 0);
  assert.ok(median < 1, `expected median 10 KB encrypt+decrypt < 1ms, got ${median.toFixed(4)}ms`);
});
