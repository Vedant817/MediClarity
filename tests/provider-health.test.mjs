// Gap F: provider health must turn a retired/unreachable model into a loud,
// machine-readable degraded signal (/api/health), never silence.
import test from "node:test";
import assert from "node:assert/strict";
import { checkProviderHealth, isReadinessAuthorized } from "../src/lib/provider-health.ts";

const KEYS = [
  "AI_PROVIDER",
  "ALLOW_HOSTED_PHI_LLM",
  "PRE_RELEASE_ALLOW_HOSTED_LLM",
  "NODE_ENV",
  "GROQ_API_KEY",
  "GROQ_MODEL",
  "GROQ_EXTRACT_MODEL",
  "GROQ_ENRICH_MODEL",
  "GROQ_SUMMARY_MODEL",
  "GROQ_CHAT_MODEL",
  "LLM_GATEWAY_BASE_URL",
  "VLLM_BASE_URL",
  "LLM_GATEWAY_MODEL",
  "ALLOW_DEVELOPMENT_FIXTURES",
];

function withEnv(vars, fn) {
  const saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const k of KEYS) delete process.env[k];
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
}

const jsonResponse =
  (body, ok = true, status = 200) =>
  async () => ({
    ok,
    status,
    json: async () => body,
  });

test("gateway: reachable /v1/models is healthy", async () => {
  await withEnv(
    {
      AI_PROVIDER: "gateway",
      LLM_GATEWAY_BASE_URL: "http://127.0.0.1:8000",
      LLM_GATEWAY_MODEL: "Qwen/Qwen2.5-14B-Instruct",
    },
    async () => {
      const h = await checkProviderHealth(
        jsonResponse({ data: [{ id: "Qwen/Qwen2.5-14B-Instruct" }] }),
      );
      assert.equal(h.degraded, false);
      assert.equal(h.status, "ok");
      assert.deepEqual(h.reasons, []);
    },
  );
});

test("gateway: missing base URL degrades cleanly", async () => {
  await withEnv({ AI_PROVIDER: "gateway" }, async () => {
    const h = await checkProviderHealth(jsonResponse({ data: [] }));
    assert.equal(h.degraded, true);
    assert.deepEqual(h.reasons, ["provider_unconfigured:LLM_GATEWAY_BASE_URL"]);
  });
});

test("gateway: unreachable server is degraded, not a throw", async () => {
  await withEnv(
    { AI_PROVIDER: "gateway", LLM_GATEWAY_BASE_URL: "http://127.0.0.1:8000" },
    async () => {
      const h = await checkProviderHealth(async () => {
        throw new Error("ECONNREFUSED");
      });
      assert.equal(h.status, "degraded");
      assert.deepEqual(h.reasons, ["provider_unreachable"]);
    },
  );
});

test("groq opt-in: a retired model id is named model_not_found", async () => {
  await withEnv(
    {
      AI_PROVIDER: "groq",
      ALLOW_HOSTED_PHI_LLM: "true",
      GROQ_API_KEY: "test-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
      GROQ_EXTRACT_MODEL: "retired/model-404",
    },
    async () => {
      const h = await checkProviderHealth(
        jsonResponse({ data: [{ id: "openai/gpt-oss-20b" }, { id: "llama-3.3-70b" }] }),
      );
      assert.equal(h.degraded, true);
      assert.ok(h.reasons.includes("model_not_found:retired/model-404"));
      assert.equal(
        h.reasons.some((r) => r.includes("gpt-oss-20b")),
        false,
      );
    },
  );
});

test("groq in production: allowed only with both ADR-0045 opt-in flags", async () => {
  await withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "groq",
      ALLOW_HOSTED_PHI_LLM: "true",
      GROQ_API_KEY: "test-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
    },
    async () => {
      const h = await checkProviderHealth(jsonResponse({ data: [{ id: "openai/gpt-oss-20b" }] }));
      assert.equal(h.degraded, true);
      assert.deepEqual(h.reasons, ["provider_refused_in_production:groq"]);
    },
  );
  await withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "groq",
      ALLOW_HOSTED_PHI_LLM: "true",
      PRE_RELEASE_ALLOW_HOSTED_LLM: "true",
      GROQ_API_KEY: "test-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
    },
    async () => {
      const h = await checkProviderHealth(jsonResponse({ data: [{ id: "openai/gpt-oss-20b" }] }));
      assert.equal(h.degraded, false);
      assert.deepEqual(h.reasons, []);
    },
  );
});

test("readiness authorization requires the configured shared secret", () => {
  const headers = (v) => ({ get: (n) => (n === "x-health-secret" ? v : null) });
  assert.equal(isReadinessAuthorized(headers("s3cret"), "s3cret"), true);
  assert.equal(isReadinessAuthorized(headers("wrong"), "s3cret"), false);
  assert.equal(isReadinessAuthorized(headers("s3cret"), undefined), false);
  assert.equal(isReadinessAuthorized(headers(null), "s3cret"), false);
});

test("groq without a key degrades as unconfigured, never throws", async () => {
  await withEnv({ AI_PROVIDER: "groq" }, async () => {
    const h = await checkProviderHealth(jsonResponse({ data: [] }));
    assert.deepEqual(h.reasons, ["provider_unconfigured:GROQ_API_KEY"]);
  });
});
