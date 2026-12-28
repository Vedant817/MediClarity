// T5.8 cost accounting (pure pieces): provider usage extraction, rate
// parsing, and microdollar computation. Unknown prices must surface as
// null (unknown), never as zero.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractTokenUsage, parseCostRates, computeCostUsdMicro } from "../src/lib/llm-usage.ts";

test("extracts LangChain usage_metadata (Groq/gateway normalized shape)", () => {
  assert.deepEqual(
    extractTokenUsage({ usage_metadata: { input_tokens: 1200, output_tokens: 300 } }),
    { inputTokens: 1200, outputTokens: 300 },
  );
});

test("missing or malformed usage yields nulls, never throws", () => {
  assert.deepEqual(extractTokenUsage({ content: "hi" }), {
    inputTokens: null,
    outputTokens: null,
  });
  assert.deepEqual(extractTokenUsage(null), { inputTokens: null, outputTokens: null });
  assert.deepEqual(extractTokenUsage(undefined), { inputTokens: null, outputTokens: null });
  assert.deepEqual(
    extractTokenUsage({ usage_metadata: { input_tokens: "x", output_tokens: -5 } }),
    { inputTokens: null, outputTokens: null },
  );
  assert.deepEqual(extractTokenUsage({ usage_metadata: { input_tokens: 42.6 } }), {
    inputTokens: 43,
    outputTokens: null,
  });
});

test("parseCostRates accepts a valid map and rejects garbage wholesale", () => {
  const rates = parseCostRates(
    JSON.stringify({
      "openai/gpt-oss-20b": { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.5 },
      free: { inputPerMTokUsd: 0, outputPerMTokUsd: 0 },
    }),
  );
  assert.equal(rates.get("openai/gpt-oss-20b")?.outputPerMTokUsd, 0.5);
  assert.equal(rates.get("free")?.inputPerMTokUsd, 0);
  assert.equal(parseCostRates(undefined).size, 0);
  assert.equal(parseCostRates("").size, 0);
  assert.equal(parseCostRates("not json").size, 0);
  assert.equal(parseCostRates("[1,2]").size, 0);
  const mixed = parseCostRates(
    JSON.stringify({
      good: { inputPerMTokUsd: 1, outputPerMTokUsd: 2 },
      negative: { inputPerMTokUsd: -1, outputPerMTokUsd: 2 },
      missing: { inputPerMTokUsd: 1 },
      wrong: "nope",
    }),
  );
  assert.deepEqual([...mixed.keys()], ["good"]);
});

test("computeCostUsdMicro: priced, free, unpriced, and partial usage", () => {
  const rates = parseCostRates(
    JSON.stringify({
      m: { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.5 },
      free: { inputPerMTokUsd: 0, outputPerMTokUsd: 0 },
    }),
  );
  // 1000 in @ $0.10/MTok = 100 µ$; 200 out @ $0.50/MTok = 100 µ$; total 200.
  assert.equal(computeCostUsdMicro("m", { inputTokens: 1000, outputTokens: 200 }, rates), 200);
  assert.equal(computeCostUsdMicro("free", { inputTokens: 9999, outputTokens: 9999 }, rates), 0);
  assert.equal(
    computeCostUsdMicro("unpriced-model", { inputTokens: 100, outputTokens: 10 }, rates),
    null,
  );
  assert.equal(computeCostUsdMicro("m", { inputTokens: null, outputTokens: 100 }, rates), 50);
});
