// T2.3 follow-up — @aws-sdk/client-kms adapter + createKmsFromEnv AWS wiring.
// Mock-level only: a fake SDK sender stands in for KMSClient.send, so no live
// AWS calls are made (no credentials exist for a live check on this box).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { DecryptCommand, EncryptCommand } from "@aws-sdk/client-kms";

import { assertProductionReady } from "../src/lib/env.ts";
import {
  AwsKms,
  AwsKmsSdkAdapter,
  CryptoError,
  createAwsKmsClientLike,
  createAwsKmsClientLikeFromEnv,
  createKmsFromEnv,
} from "../src/server/crypto/index.ts";

const KEY_ID = "arn:aws:kms:ap-south-1:111122223333:key/abc-123";
const DUMMY_ACCESS_KEY = "AKID-DUMMY-EXAMPLE-NOT-REAL";
const DUMMY_SECRET_KEY = "dummy-secret-value-not-a-real-aws-secret";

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

/** Fake SDK sender: records commands, reverses bytes like the legacy fake. */
function fakeSender(options = {}) {
  const seen = [];
  return {
    seen,
    async send(command) {
      seen.push(command);
      if (command instanceof EncryptCommand) {
        if (options.fail) throw new Error(`sdk failure ${DUMMY_SECRET_KEY}`);
        return {
          CiphertextBlob: Buffer.from(command.input.Plaintext).reverse(),
          KeyId: command.input.KeyId,
        };
      }
      if (command instanceof DecryptCommand) {
        if (options.fail) throw new Error(`sdk failure ${DUMMY_SECRET_KEY}`);
        return {
          Plaintext: Buffer.from(command.input.CiphertextBlob).reverse(),
          KeyId: command.input.KeyId,
        };
      }
      throw new Error("unexpected command type");
    },
  };
}

const NO_KMS_CREDS = {
  AWS_KMS_ACCESS_KEY_ID: undefined,
  AWS_KMS_SECRET_ACCESS_KEY: undefined,
  AWS_KMS_SESSION_TOKEN: undefined,
};

test("AwsKmsSdkAdapter maps AwsKmsClientLike calls onto Encrypt/Decrypt commands", async () => {
  const sender = fakeSender();
  const adapter = new AwsKmsSdkAdapter(sender);
  const plaintext = randomBytes(32);

  const encrypted = await adapter.encrypt({
    KeyId: KEY_ID,
    Plaintext: plaintext,
    EncryptionContext: { orgId: "tenant-a", dekVersion: "1" },
  });
  assert.ok(sender.seen[0] instanceof EncryptCommand);
  assert.equal(sender.seen[0].input.KeyId, KEY_ID);
  assert.deepEqual(Buffer.from(sender.seen[0].input.Plaintext), plaintext);
  assert.deepEqual(sender.seen[0].input.EncryptionContext, {
    orgId: "tenant-a",
    dekVersion: "1",
  });
  assert.deepEqual(Buffer.from(encrypted.CiphertextBlob), Buffer.from(plaintext).reverse());
  assert.equal(encrypted.KeyId, KEY_ID);

  // Optional KeyId/EncryptionContext are omitted from the command when absent.
  const decrypted = await adapter.decrypt({ CiphertextBlob: encrypted.CiphertextBlob });
  assert.ok(sender.seen[1] instanceof DecryptCommand);
  assert.equal("KeyId" in sender.seen[1].input, false);
  assert.equal("EncryptionContext" in sender.seen[1].input, false);
  assert.deepEqual(Buffer.from(decrypted.Plaintext), plaintext);
});

test("AwsKmsSdkAdapter and createAwsKmsClientLike fail closed without a usable sender/credentials", () => {
  for (const bad of [null, undefined, {}, { send: "not-a-function" }]) {
    assert.throws(
      () => new AwsKmsSdkAdapter(bad),
      (err) => err instanceof CryptoError && err.code === "KMS_CONFIG_ERROR",
    );
  }
  // No sender and no explicit credentials: never fall back to the SDK
  // default credential chain (shared config / IMDS / ambient env).
  assert.throws(
    () => createAwsKmsClientLike(),
    (err) => err instanceof CryptoError && err.code === "KMS_CONFIG_ERROR",
  );
  assert.throws(
    () => createAwsKmsClientLike({ credentials: { accessKeyId: DUMMY_ACCESS_KEY } }),
    (err) => err instanceof CryptoError && err.code === "KMS_CONFIG_ERROR",
  );
});

test("AwsKms over the SDK adapter round-trips and keeps strict kekId equality", async () => {
  const sender = fakeSender();
  const kms = new AwsKms({
    client: new AwsKmsSdkAdapter(sender),
    keyId: KEY_ID,
    region: "ap-south-1",
  });
  const dek = randomBytes(32);
  const ctx = { orgId: "tenant-a", dekVersion: 1, purpose: "dek" };

  const wrapped = await kms.wrap(dek, ctx);
  assert.ok(wrapped.startsWith("aws-kms-v1."));
  assert.deepEqual(Buffer.from(await kms.unwrap(wrapped, kms.keyId, ctx)), dek);
  assert.equal(sender.seen[0].input.EncryptionContext.orgId, "tenant-a");
  assert.equal(sender.seen[1].input.KeyId, KEY_ID);

  // Strict-equality kekId check fires before any SDK call. Key rotation
  // would need a rewrap path, which is deliberately out of scope here.
  const callsBefore = sender.seen.length;
  await assert.rejects(
    () => kms.unwrap(wrapped, "arn:aws:kms:ap-south-1:111122223333:key/other", ctx),
    (err) => err instanceof CryptoError && err.code === "KEK_MISMATCH",
  );
  assert.equal(sender.seen.length, callsBefore);
});

test("SDK failures surface as generic KMS_ERROR without leaking sender error detail", async () => {
  const kms = new AwsKms({
    client: new AwsKmsSdkAdapter(fakeSender({ fail: true })),
    keyId: KEY_ID,
  });
  await assert.rejects(
    () => kms.wrap(randomBytes(32)),
    (err) =>
      err instanceof CryptoError &&
      err.code === "KMS_ERROR" &&
      !err.message.includes(DUMMY_SECRET_KEY) &&
      !err.message.includes("sdk failure"),
  );
});

test("createKmsFromEnv builds AwsKms from an injected SDK sender without env credentials", async () => {
  await withEnv(
    {
      ...NO_KMS_CREDS,
      NODE_ENV: "test",
      KMS_PROVIDER: "aws",
      AWS_KMS_KEY_ID: KEY_ID,
      AWS_KMS_REGION: "ap-south-1",
    },
    async () => {
      const sender = fakeSender();
      const kms = createKmsFromEnv({ awsSdkSender: sender });
      assert.ok(kms instanceof AwsKms);
      assert.equal(kms.keyId, KEY_ID);
      assert.equal(kms.region, "ap-south-1");

      const dek = randomBytes(32);
      const wrapped = await kms.wrap(dek, { orgId: "tenant-a" });
      assert.deepEqual(
        Buffer.from(await kms.unwrap(wrapped, kms.keyId, { orgId: "tenant-a" })),
        dek,
      );
      assert.ok(sender.seen[0] instanceof EncryptCommand);
    },
  );
});

test("createKmsFromEnv default AWS client is present-gated on env credentials", async () => {
  const base = {
    NODE_ENV: "test",
    KMS_PROVIDER: "aws",
    AWS_KMS_KEY_ID: KEY_ID,
    AWS_KMS_REGION: "ap-south-1",
  };
  // Neither credential: fail closed with a config error naming the variables.
  await withEnv({ ...base, ...NO_KMS_CREDS }, () => {
    assert.throws(
      () => createKmsFromEnv(),
      (err) =>
        err instanceof CryptoError &&
        err.code === "KMS_CONFIG_ERROR" &&
        err.message.includes("AWS_KMS_ACCESS_KEY_ID") &&
        err.message.includes("AWS_KMS_SECRET_ACCESS_KEY"),
    );
  });
  // Partial pair and lone session token are also refused.
  await withEnv({ ...base, ...NO_KMS_CREDS, AWS_KMS_ACCESS_KEY_ID: DUMMY_ACCESS_KEY }, () => {
    assert.throws(
      () => createAwsKmsClientLikeFromEnv(),
      (err) => err instanceof CryptoError && err.code === "KMS_CONFIG_ERROR",
    );
  });
  await withEnv({ ...base, ...NO_KMS_CREDS, AWS_KMS_SESSION_TOKEN: "dummy-token" }, () => {
    assert.throws(
      () => createAwsKmsClientLikeFromEnv(),
      (err) =>
        err instanceof CryptoError &&
        err.code === "KMS_CONFIG_ERROR" &&
        err.message.includes("AWS_KMS_SESSION_TOKEN"),
    );
  });
  // Both credentials present: a real KMSClient is constructed (construction
  // only — no request is sent, so this stays offline/mock-level evidence).
  await withEnv(
    {
      ...base,
      AWS_KMS_ACCESS_KEY_ID: DUMMY_ACCESS_KEY,
      AWS_KMS_SECRET_ACCESS_KEY: DUMMY_SECRET_KEY,
      AWS_KMS_SESSION_TOKEN: undefined,
    },
    () => {
      const kms = createKmsFromEnv();
      assert.ok(kms instanceof AwsKms);
      assert.equal(kms.keyId, KEY_ID);
    },
  );
});

test("default AWS SDK client stays refused in production (HA-015 gate)", async () => {
  await withEnv(
    {
      NODE_ENV: "production",
      KMS_PROVIDER: "aws",
      AWS_KMS_KEY_ID: KEY_ID,
      AWS_KMS_REGION: "ap-south-1",
      AWS_KMS_ACCESS_KEY_ID: DUMMY_ACCESS_KEY,
      AWS_KMS_SECRET_ACCESS_KEY: DUMMY_SECRET_KEY,
    },
    () => {
      assert.throws(
        () => createKmsFromEnv(),
        (err) =>
          err instanceof CryptoError &&
          err.code === "KMS_CONFIG_ERROR" &&
          err.message.includes("HA-015"),
      );
    },
  );
});

test("production boot still refuses KMS_PROVIDER=aws until HA-015 verification", () => {
  const baseProd = {
    NODE_ENV: "production",
    MONGO_URI: "mongodb://127.0.0.1:27017/mediclarity",
    CLERK_SECRET_KEY: "sk_test_dummy",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_dummy",
    AUDIT_HASH_SECRET: "audit-secret-value-at-least-32-bytes-long",
    AI_PROVIDER: "gateway",
    LLM_GATEWAY_BASE_URL: "http://vllm.internal:8000",
    LLM_GATEWAY_MODEL: "qwen2.5:7b",
  };
  assert.throws(
    () =>
      assertProductionReady({
        ...baseProd,
        KMS_PROVIDER: "aws",
        AWS_KMS_KEY_ID: KEY_ID,
        AWS_KMS_REGION: "ap-south-1",
        AWS_KMS_ACCESS_KEY_ID: DUMMY_ACCESS_KEY,
        AWS_KMS_SECRET_ACCESS_KEY: DUMMY_SECRET_KEY,
      }),
    (err) => /KMS_PROVIDER=aws/.test(err.message) && /HA-015/.test(err.message),
  );
});
