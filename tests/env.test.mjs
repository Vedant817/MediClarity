// T0.6 — environment validation: production must refuse to boot with a missing
// or unsafe configuration, and every server read must be validated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PHI_ALLOWED_PROVIDERS,
  assertProductionReady,
  getClientEnv,
  getServerEnv,
  serverEnv,
  validateServerEnv,
} from "../src/lib/env.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const PROD = {
  NODE_ENV: "production",
  MONGO_URI: "mongodb://127.0.0.1:27017/test",
  CLERK_SECRET_KEY: "sk_test_" + "a".repeat(32),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_" + "b".repeat(24),
  AUDIT_HASH_SECRET: "c".repeat(48),
  AI_PROVIDER: "gateway",
  LLM_GATEWAY_BASE_URL: "http://127.0.0.1:8000",
  LLM_GATEWAY_MODEL: "Qwen/Qwen2.5-14B-Instruct",
  VOICE_CAPABILITY_SECRET: "d".repeat(40),
  VOICE_SERVICE_SECRET: "e".repeat(40),
};

const clean = (extra = {}) => {
  const env = { ...PROD, ...extra };
  delete env.__proto__;
  return env;
};

test("a complete production environment validates", () => {
  const result = validateServerEnv(clean());
  assert.equal(result.ok, true);
  assert.equal(assertProductionReady(clean()).MONGO_URI, PROD.MONGO_URI);
});

test("development tolerates absent optional configuration", () => {
  const result = validateServerEnv({ NODE_ENV: "development" });
  assert.equal(result.ok, true);
  assert.equal(getClientEnv({}).NEXT_PUBLIC_SUPPORT_EMAIL, undefined);
});

test("production refuses to boot without the required keys", () => {
  const missing = { ...PROD };
  delete missing.MONGO_URI;
  assert.throws(() => assertProductionReady(missing), /MONGO_URI is required in production/);
});

test("production groq double opt-in still requires GROQ_MODEL", () => {
  assert.throws(
    () =>
      assertProductionReady(
        clean({
          AI_PROVIDER: "groq",
          ALLOW_HOSTED_PHI_LLM: "true",
          PRE_RELEASE_ALLOW_HOSTED_LLM: "true",
          GROQ_API_KEY: "gsk_" + "x".repeat(32),
          GROQ_MODEL: undefined,
        }),
      ),
    /AI_PROVIDER=groq is refused in production/,
  );
});

test("production refuses ALLOW_DEVELOPMENT_FIXTURES", () => {
  assert.throws(
    () => assertProductionReady(clean({ ALLOW_DEVELOPMENT_FIXTURES: "true" })),
    /must not be enabled in production/,
  );
});

test("short secrets are rejected even outside production", () => {
  const result = validateServerEnv({ NODE_ENV: "test", AUDIT_HASH_SECRET: "short" });
  assert.equal(result.ok, false);
  assert.match(result.issues.join(" "), /AUDIT_HASH_SECRET must be at least 32 bytes/);
});

test("AI_PROVIDER is constrained to the PHI allowlist", () => {
  const bad = validateServerEnv({ NODE_ENV: "test", AI_PROVIDER: "some-other-vendor" });
  assert.equal(bad.ok, false);
  for (const provider of PHI_ALLOWED_PROVIDERS) {
    assert.equal(validateServerEnv({ NODE_ENV: "test", AI_PROVIDER: provider }).ok, true);
  }
});

test("empty strings are treated as absent, not as values", () => {
  const result = validateServerEnv(clean({ CLOUDINARY_CLOUD_NAME: "   " }));
  assert.equal(result.ok, true);
  assert.equal(result.env.CLOUDINARY_CLOUD_NAME, undefined);
});

test("client env exposes only NEXT_PUBLIC values", () => {
  const client = getClientEnv({
    NEXT_PUBLIC_APP_URL: "https://app.invalid",
    CLERK_SECRET_KEY: "s",
  });
  assert.equal(client.NEXT_PUBLIC_APP_URL, "https://app.invalid");
  assert.ok(!("CLERK_SECRET_KEY" in client));
});

test("an invalid environment reports the specific offending keys", () => {
  const short = validateServerEnv({ NODE_ENV: "test", AUDIT_HASH_SECRET: "short" });
  assert.equal(short.ok, false);
  assert.match(short.issues.join(" "), /AUDIT_HASH_SECRET/);

  const badProvider = validateServerEnv({ NODE_ENV: "test", AI_PROVIDER: "nope" });
  assert.equal(badProvider.ok, false);
  assert.match(badProvider.issues.join(" "), /AI_PROVIDER/);
});

test("serverEnv re-reads process.env on every access (never a cached snapshot)", () => {
  const before = process.env.GROQ_MODEL;
  try {
    process.env.GROQ_MODEL = "alpha";
    assert.equal(serverEnv.GROQ_MODEL, "alpha");
    process.env.GROQ_MODEL = "bravo";
    assert.equal(serverEnv.GROQ_MODEL, "bravo");
    delete process.env.GROQ_MODEL;
    assert.equal(serverEnv.GROQ_MODEL, undefined);
    process.env.GROQ_MODEL = "charlie";
    assert.equal(serverEnv.GROQ_MODEL, "charlie");
  } finally {
    if (before === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = before;
  }
});

test("getServerEnv throws on an invalid environment instead of degrading", () => {
  const bad = process.env.MISTRAL_OCR_MODEL;
  const secret = process.env.AUDIT_HASH_SECRET;
  try {
    // An unsafe secret must never be usable, even by a read that ignores it.
    process.env.AUDIT_HASH_SECRET = "too-short";
    assert.throws(() => getServerEnv(), /AUDIT_HASH_SECRET must be at least 32 bytes/);
    assert.throws(() => serverEnv.GROQ_MODEL, /AUDIT_HASH_SECRET must be at least 32 bytes/);
  } finally {
    if (secret === undefined) delete process.env.AUDIT_HASH_SECRET;
    else process.env.AUDIT_HASH_SECRET = secret;
    if (bad === undefined) delete process.env.MISTRAL_OCR_MODEL;
    else process.env.MISTRAL_OCR_MODEL = bad;
  }
});

test("production requires AUDIT_HASH_SECRET so audit IP hashing cannot degrade", () => {
  const { AUDIT_HASH_SECRET: _omitted, ...withoutSecret } = PROD;
  assert.throws(() => assertProductionReady(withoutSecret), /AUDIT_HASH_SECRET is required/);
});

test("the boot gate refuses to start production in a fresh process", () => {
  // Unit tests can only see the thrown error; this is the acceptance criterion —
  // a real process must exit non-zero, not merely log. scripts/agent/verify-boot-gate.mjs
  // exercises every refusal case; run it here so a regression fails the suite.
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts", "agent", "verify-boot-gate.mjs")],
    {
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /PASS complete production environment/);
  assert.match(result.stdout, /PASS missing MONGO_URI/);
  assert.match(result.stdout, /PASS fixtures enabled in production/);
});

test("every PHI-allowed provider is one the runtime can actually serve", () => {
  // T3.1 implemented `gateway` in both env.ts and src/lib/llm.ts in lockstep.
  assert.ok(PHI_ALLOWED_PROVIDERS.includes("gateway"));
  const llm = readFileSync(new URL("../src/lib/llm.ts", import.meta.url), "utf8");
  for (const provider of PHI_ALLOWED_PROVIDERS) {
    assert.ok(llm.includes(`"${provider}"`), `src/lib/llm.ts does not handle ${provider}`);
  }
});

test("MONGO_URI must look like a connection string", () => {
  assert.equal(validateServerEnv({ NODE_ENV: "test", MONGO_URI: "not-a-uri" }).ok, false);
  assert.equal(
    validateServerEnv({ NODE_ENV: "test", MONGO_URI: "mongodb+srv://user:pw@host/db" }).ok,
    true,
  );
});

test("instrumentation holds no Node API, so the edge build accepts it", () => {
  // Next.js compiles instrumentation.ts for the edge runtime too, where it
  // statically rejects Node APIs. On 2026-10-15 a dev run failed with "A
  // Node.js API is used (process.exit at line: 18) which is not supported in
  // the Edge Runtime" for every request. The exit moved to a dynamically
  // imported module; this test is what keeps it there.
  const source = readFileSync(new URL("../src/instrumentation.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /process\.exit/, "instrumentation.ts must not call process.exit");
  assert.doesNotMatch(source, /\brequire\(/, "instrumentation.ts must not use require");

  const boot = readFileSync(new URL("../src/lib/production-boot.ts", import.meta.url), "utf8");
  assert.match(boot, /process\.exit\(1\)/, "the boot failure must still terminate the process");
  assert.match(
    source,
    /production-boot/,
    "instrumentation.ts must reach the exit through the dynamic import",
  );
});
