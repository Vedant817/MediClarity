import test from "node:test";
import assert from "node:assert/strict";
import {
  getLLM,
  groqModelForTask,
  invokeWithRetry,
  isTransientLLMError,
  isRateLimitError,
  rateLimitDelayMs,
  scrubLlmInput,
} from "../src/lib/llm.ts";
import { createEgressScrubSession } from "../src/server/security/egress-guard.ts";

const ROUTING_KEYS = [
  "GROQ_MODEL",
  "GROQ_EXTRACT_MODEL",
  "GROQ_ENRICH_MODEL",
  "GROQ_SUMMARY_MODEL",
  "GROQ_CHAT_MODEL",
  "AI_PROVIDER",
  "ALLOW_HOSTED_PHI_LLM",
  "PRE_RELEASE_ALLOW_HOSTED_LLM",
  "GROQ_API_KEY",
  "LLM_GATEWAY_BASE_URL",
  "LLM_GATEWAY_MODEL",
  "ALLOW_DEVELOPMENT_FIXTURES",
  "NODE_ENV",
];

function withEnv(vars, fn) {
  const saved = {};
  for (const key of ROUTING_KEYS) saved[key] = process.env[key];
  for (const key of ROUTING_KEYS) delete process.env[key];
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const key of ROUTING_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(saved)) {
      if (value !== undefined) process.env[key] = value;
    }
  }
}

test("model routing defaults every task to GROQ_MODEL", () => {
  withEnv({ GROQ_MODEL: "openai/gpt-oss-20b" }, () => {
    for (const task of [
      "extract",
      "enrich",
      "summary",
      "chat",
      "triage",
      "translate",
      "scheduler",
      "follow-up",
    ]) {
      assert.equal(groqModelForTask(task), "openai/gpt-oss-20b");
    }
  });
});

test("model routing honors per-task overrides for free-tier buckets", () => {
  withEnv(
    {
      GROQ_MODEL: "openai/gpt-oss-20b",
      GROQ_EXTRACT_MODEL: "openai/gpt-oss-20b",
      GROQ_ENRICH_MODEL: "openai/gpt-oss-120b",
      GROQ_SUMMARY_MODEL: "qwen/qwen3.6-27b",
      GROQ_CHAT_MODEL: "groq/compound-mini",
    },
    () => {
      assert.equal(groqModelForTask("extract"), "openai/gpt-oss-20b");
      assert.equal(groqModelForTask("enrich"), "openai/gpt-oss-120b");
      assert.equal(groqModelForTask("summary"), "qwen/qwen3.6-27b");
      assert.equal(groqModelForTask("chat"), "groq/compound-mini");
      assert.equal(groqModelForTask("triage"), "groq/compound-mini");
    },
  );
});

test("PHI tasks refuse the hosted provider without the explicit opt-in", () => {
  withEnv({ AI_PROVIDER: "groq", GROQ_API_KEY: "test-key" }, () => {
    assert.throws(() => getLLM("extract"), /Refusing to send PHI to hosted provider "groq"/);
    assert.throws(() => getLLM("summary"), /Refusing to send PHI/);
    assert.throws(() => getLLM("chat"), /Refusing to send PHI/);
  });
});

test("hosted provider works only behind ALLOW_HOSTED_PHI_LLM=true", () => {
  withEnv(
    {
      AI_PROVIDER: "groq",
      GROQ_API_KEY: "test-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
      ALLOW_HOSTED_PHI_LLM: "true",
    },
    () => {
      const model = getLLM("extract");
      assert.equal(typeof model.invoke, "function");
    },
  );
});

test("self-hosted gateway is selectable as the default PHI provider", () => {
  withEnv(
    {
      AI_PROVIDER: "gateway",
      LLM_GATEWAY_MODEL: "Qwen/Qwen2.5-14B-Instruct",
      LLM_GATEWAY_BASE_URL: "http://127.0.0.1:8000",
    },
    () => {
      const model = getLLM("summary");
      assert.equal(typeof model.invoke, "function");
    },
  );
});

test("production refuses the hosted provider even with the opt-in flag", () => {
  withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "groq",
      GROQ_API_KEY: "test-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
      ALLOW_HOSTED_PHI_LLM: "true",
    },
    () => {
      assert.throws(() => getLLM("extract"), /hosted provider "groq" in production/);
    },
  );
});

test("production refuses the hosted provider with PRE_RELEASE_ALLOW_HOSTED_LLM alone", () => {
  withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "groq",
      GROQ_API_KEY: "test-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
      PRE_RELEASE_ALLOW_HOSTED_LLM: "true",
    },
    () => {
      assert.throws(() => getLLM("extract"), /hosted provider "groq" in production/);
    },
  );
});

test("production allows groq only with both ADR-0045 opt-in flags", () => {
  withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "groq",
      GROQ_API_KEY: "test-key",
      GROQ_MODEL: "openai/gpt-oss-20b",
      ALLOW_HOSTED_PHI_LLM: "true",
      PRE_RELEASE_ALLOW_HOSTED_LLM: "true",
    },
    () => {
      const model = getLLM("extract");
      assert.equal(typeof model.invoke, "function");
    },
  );
});

test("production refuses a hosted or insecure gateway endpoint", () => {
  withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "gateway",
      LLM_GATEWAY_MODEL: "Qwen/Qwen2.5-14B-Instruct",
      LLM_GATEWAY_BASE_URL: "http://evil.example/exfil",
    },
    () => {
      assert.throws(() => getLLM("summary"), /must use HTTPS or a private cluster\/loopback host/);
    },
  );
});

test("production allows bare Compose/K8s service hostname for gateway", () => {
  withEnv(
    {
      NODE_ENV: "production",
      AI_PROVIDER: "gateway",
      LLM_GATEWAY_MODEL: "Qwen/Qwen2.5-14B-Instruct",
      LLM_GATEWAY_BASE_URL: "http://vllm:8000",
    },
    () => {
      const model = getLLM("summary");
      assert.equal(typeof model.invoke, "function");
    },
  );
});

test("unset AI_PROVIDER resolves to the self-hosted gateway branch", () => {
  // With AI_PROVIDER deleted, production must demand LLM_GATEWAY_MODEL - proof
  // the default branch is gateway, not groq (QA2 F5 regression pin).
  withEnv({ NODE_ENV: "production" }, () => {
    assert.throws(() => getLLM("summary"), /LLM_GATEWAY_MODEL must be configured in production/);
  });
});

test("detects rate-limit failures across error shapes", () => {
  assert.equal(isRateLimitError({ status: 429 }), true);
  assert.equal(isRateLimitError({ code: "rate_limit_exceeded" }), true);
  assert.equal(isRateLimitError(new Error("429 rate_limit_exceeded")), true);
  assert.equal(isRateLimitError(new Error("Rate limit reached, try again in 13s")), true);
  assert.equal(isRateLimitError(new Error("Model did not return JSON")), false);
  assert.equal(isRateLimitError(null), false);
});

test("honors Groq retry-after hint and backs off otherwise", () => {
  const hinted = rateLimitDelayMs(new Error("Please try again in 13.2825s."), 0);
  assert.ok(hinted >= 13782 && hinted <= 13783);
  assert.equal(rateLimitDelayMs(new Error("429"), 0), 4000);
  assert.equal(rateLimitDelayMs(new Error("429"), 1), 8000);
  assert.equal(rateLimitDelayMs(new Error("429"), 10), 60000);
});

test("invokeWithRetry waits out rate limits then succeeds", async () => {
  const sleeps = [];
  let calls = 0;
  const result = await invokeWithRetry(
    () => {
      calls += 1;
      if (calls < 3) throw new Error("Rate limit reached, try again in 0.01s");
      return Promise.resolve("ok");
    },
    {
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    },
  );
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.equal(sleeps.length, 2);
});

test("invokeWithRetry rethrows non-transient errors immediately", async () => {
  let calls = 0;
  await assert.rejects(
    invokeWithRetry(() => {
      calls += 1;
      return Promise.reject(new Error("Model did not return JSON"));
    }),
    /did not return JSON/,
  );
  assert.equal(calls, 1);
});

test("detects retryable provider and network failures", () => {
  assert.equal(isTransientLLMError({ status: 503, message: "Service unavailable" }), true);
  assert.equal(isTransientLLMError(new Error("fetch failed: ECONNRESET")), true);
  assert.equal(isTransientLLMError({ status: 400, message: "Bad request" }), false);
});

test("invokeWithRetry retries transient 5xx failures", async () => {
  let attempts = 0;
  const result = await invokeWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 2) throw Object.assign(new Error("provider overloaded"), { status: 503 });
      return "ok";
    },
    { retries: 2, sleep: async () => {} },
  );
  assert.equal(result, "ok");
  assert.equal(attempts, 2);
});

test("scrubLlmInput scrubs strings, tuples, multimodal text, and PromptValues fail-closed", () => {
  const session = createEgressScrubSession();
  const tupleResult = scrubLlmInput(
    [
      ["human", "Email me at patient@example.com"],
      ["user", [{ type: "text", text: "Phone +91 9876543210" }]],
    ],
    session,
  );
  assert.ok(Array.isArray(tupleResult));
  assert.ok(!JSON.stringify(tupleResult).includes("patient@example.com"));
  assert.ok(!JSON.stringify(tupleResult).includes("9876543210"));

  const promptValue = {
    toChatMessages: () => [{ role: "user", content: "Report for patient@example.com" }],
  };
  const pvResult = scrubLlmInput(promptValue, session);
  assert.ok(Array.isArray(pvResult));
  assert.equal(pvResult.length, 1);
  assert.equal(pvResult[0].role, "user");
  assert.ok(typeof pvResult[0].content === "string");
  assert.ok(!pvResult[0].content.includes("patient@example.com"));

  assert.throws(
    () => scrubLlmInput({ raw: "patient@example.com" }, session),
    /Unsupported LLM input/,
  );
  assert.throws(() => scrubLlmInput([{ foo: "bar" }], session), /Unsupported LLM message/);
  assert.throws(
    () =>
      scrubLlmInput([{ role: "user", content: [{ type: "image_url", url: "data:x" }] }], session),
    /Unsupported LLM message content part/,
  );
});
