// Gap F: provider health must turn a retired/unreachable model into a loud,
// machine-readable degraded signal (/api/health), never silence.
import test from "node:test";
import assert from "node:assert/strict";
import { checkProviderHealth, isReadinessAuthorized } from "../src/lib/provider-health.ts";

const KEYS = [
  "AI_PROVIDER",
  "ALLOW_HOSTED_PHI_LLM",
  "GROQ_API_KEY",
  "GROQ_MODEL",
  "GROQ_EXTRACT_MODEL",
  "GROQ_ENRICH_MODEL",
  "GROQ_SUMMARY_MODEL",
  "GROQ_CHAT_MODEL",
  "OLLAMA_MODEL",
  "OLLAMA_BASE_URL",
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

test("ollama: configured model present is healthy", async () => {
  await withEnv({ AI_PROVIDER: "ollama", OLLAMA_MODEL: "qwen2.5:7b" }, async () => {
    const h = await checkProviderHealth(
      jsonResponse({ models: [{ name: "qwen2.5:7b" }, { name: "llama3.1:8b" }] }),
    );
    assert.equal(h.degraded, false);
    assert.equal(h.status, "ok");
    assert.deepEqual(h.reasons, []);
  });
});

test("ollama: missing configured model is degraded with a reason", async () => {
  await withEnv({ AI_PROVIDER: "ollama", OLLAMA_MODEL: "qwen2.5:7b" }, async () => {
    const h = await checkProviderHealth(jsonResponse({ models: [{ name: "llama3.1:8b" }] }));
    assert.equal(h.degraded, true);
    assert.deepEqual(h.reasons, ["model_not_present:qwen2.5:7b"]);
  });
});

test("ollama: unreachable server is degraded, not a throw", async () => {
  await withEnv({ AI_PROVIDER: "ollama", OLLAMA_MODEL: "qwen2.5:7b" }, async () => {
    const h = await checkProviderHealth(async () => {
      throw new Error("ECONNREFUSED");
    });
    assert.equal(h.status, "degraded");
    assert.deepEqual(h.reasons, ["provider_unreachable"]);
  });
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

test("ollama: untagged configured model matches :latest and tagged installs", async () => {
  await withEnv({ AI_PROVIDER: "ollama", OLLAMA_MODEL: "qwen2.5" }, async () => {
    const h = await checkProviderHealth(jsonResponse({ models: [{ name: "qwen2.5:latest" }] }));
    assert.equal(h.degraded, false);
  });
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
