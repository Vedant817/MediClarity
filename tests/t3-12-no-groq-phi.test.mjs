// P3 T3.12: prove Groq is unreachable for EVERY PHI task in production,
// and prove AI_PROVIDER=gateway routes cleanly through the self-hosted gateway.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { LLM_TASKS, extractionSettings, getLLM } from "../src/lib/llm.ts";
import { assertProductionReady } from "../src/lib/env.ts";

const KEYS = [
  "NODE_ENV",
  "AI_PROVIDER",
  "ALLOW_HOSTED_PHI_LLM",
  "GROQ_API_KEY",
  "GROQ_MODEL",
  "OLLAMA_MODEL",
  "OLLAMA_BASE_URL",
  "LLM_GATEWAY_BASE_URL",
  "LLM_GATEWAY_MODEL",
  "LLM_GATEWAY_API_KEY",
  "MONGO_URI",
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "AUDIT_HASH_SECRET",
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
    for (const [k, v] of Object.entries(saved)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
}

test("T3.12: production refuses Groq unconditionally for every single LLMTask", () => {
  assert.ok(LLM_TASKS.length >= 9);
  withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "groq",
      ALLOW_HOSTED_PHI_LLM: "true",
      GROQ_API_KEY: "dummy-groq-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
    },
    () => {
      for (const task of LLM_TASKS) {
        assert.throws(
          () => getLLM(task),
          /Refusing hosted provider "groq" in production/,
          `expected refusal for task ${task}`,
        );
      }
    },
  );
});

test("T3.12: production boot accepts self-hosted gateway and rejects insecure external HTTP", () => {
  const baseProd = {
    NODE_ENV: "production",
    MONGO_URI: "mongodb://127.0.0.1:27017/mediclarity",
    CLERK_SECRET_KEY: "sk_test_dummy",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_dummy",
    AUDIT_HASH_SECRET: "audit-secret-value-at-least-32-bytes-long",
    AI_PROVIDER: "gateway",
    LLM_GATEWAY_MODEL: "qwen2.5:7b",
  };
  assert.doesNotThrow(() =>
    assertProductionReady({ ...baseProd, LLM_GATEWAY_BASE_URL: "http://vllm.internal:8000" }),
  );
  assert.throws(
    () => assertProductionReady({ ...baseProd, LLM_GATEWAY_BASE_URL: "http://public.example.com" }),
    /HTTPS or a private cluster\/loopback host/,
  );
});

test("T3.12: AI_PROVIDER=gateway invokes OpenAI-compatible self-hosted endpoint", async () => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    requests.push({
      url: req.url,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "[]" } }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const res = await new Promise((resolve, reject) => {
      withEnv(
        {
          AI_PROVIDER: "gateway",
          LLM_GATEWAY_BASE_URL: `http://127.0.0.1:${port}`,
          LLM_GATEWAY_MODEL: "qwen2.5:7b",
        },
        () => {
          assert.equal(extractionSettings().llmProvider, "gateway");
          getLLM("extract").invoke("test prompt").then(resolve, reject);
        },
      );
    });
    assert.equal(res.content, "[]");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/chat/completions");
    assert.equal(requests[0].body.model, "qwen2.5:7b");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
