// P5 T5.4 — LLM spans carry metadata only, never prompt or completion content.
import assert from "node:assert/strict";
import { test } from "node:test";

import { LLM_TASKS } from "../src/lib/llm.ts";
import {
  llmSpanAttributes,
  llmUsageAttributes,
  PROMPT_VERSIONS,
  withLlmTrace,
} from "../src/lib/llm-observability.ts";
import { safeAttributes } from "../src/lib/telemetry.ts";

test("every LLM task has a versioned prompt and nothing else", () => {
  assert.equal(Object.keys(PROMPT_VERSIONS).length, LLM_TASKS.length);
  for (const task of LLM_TASKS) {
    assert.match(PROMPT_VERSIONS[task], /^[a-z-]+-v\d+$/, task);
  }
});

test("span attributes are metadata only and all survive the allowlist", () => {
  const attrs = llmSpanAttributes({
    task: "summary",
    model: "qwen2.5:7b",
    promptVersion: "summary-v1",
    // Content-bearing fields are ignored by construction.
    prompt: "Asha Verma called from 9876543210",
    completion: "you have anemia",
  });
  assert.deepEqual(attrs, {
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "qwen2.5:7b",
    "mediclarity.llm.task": "summary",
    "mediclarity.prompt.version": "summary-v1",
  });
  assert.deepEqual(safeAttributes(attrs), attrs, "every key is allowlisted");
  const serialized = JSON.stringify(attrs);
  assert.ok(!serialized.includes("Asha"));
  assert.ok(!serialized.includes("9876543210"));
  assert.ok(!serialized.includes("anemia"));
});

test("usage attributes carry tokens and nothing from the response content", () => {
  const attrs = llmUsageAttributes({
    content: "Asha Verma 9876543210",
    usage_metadata: { input_tokens: 12, output_tokens: 7 },
  });
  assert.deepEqual(attrs, { "gen_ai.usage.input_tokens": 12, "gen_ai.usage.output_tokens": 7 });
  assert.deepEqual(llmUsageAttributes({ content: "no usage" }), {});
  assert.deepEqual(
    llmUsageAttributes({ usage_metadata: { input_tokens: Number.NaN, output_tokens: "9" } }),
    {},
  );
});

test("withLlmTrace preserves the invoke contract and propagates errors", async () => {
  const model = {
    invoke: async (input) => ({
      content: `echo ${input}`,
      usage_metadata: { input_tokens: 3, output_tokens: 2 },
    }),
  };
  const traced = withLlmTrace(model, { task: "chat", model: "m", promptVersion: "chat-v1" });
  assert.deepEqual(await traced.invoke("hi"), {
    content: "echo hi",
    usage_metadata: { input_tokens: 3, output_tokens: 2 },
  });

  const failing = withLlmTrace(
    {
      invoke: async () => {
        throw new Error("boom");
      },
    },
    { task: "chat", model: "m", promptVersion: "chat-v1" },
  );
  await assert.rejects(failing.invoke("x"), /boom/);
});
