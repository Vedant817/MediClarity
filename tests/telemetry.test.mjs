// P5 T5.3 — telemetry is PHI-safe by construction and off unless configured.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  initTelemetry,
  recordCount,
  recordMetric,
  safeAttributes,
  shutdownTelemetry,
  withSpan,
} from "../src/lib/telemetry.ts";

test("safeAttributes allowlists keys and drops PHI-looking values", () => {
  const attrs = safeAttributes({
    "pipeline.step": "normalize",
    "labs.count": 12,
    "unit.converted": true,
    "llm.model": "qwen2.5:7b",
    "http.route": "/api/summaries",
    "span.name": "ingest.persist",
    // Unknown keys never survive, whatever they hold.
    prompt: "patient text",
    "patient.name": "Asha Verma",
    // An allowlisted key whose value would scrub is dropped, not leaked.
    "error.type": "failed for 9876543210",
    // Non-finite numbers are not metrics.
    "latency.ms": Number.POSITIVE_INFINITY,
    // Strings are bounded.
    "ocr.provider": "x".repeat(300),
  });
  assert.deepEqual(Object.keys(attrs).sort(), [
    "http.route",
    "labs.count",
    "llm.model",
    "ocr.provider",
    "pipeline.step",
    "span.name",
    "unit.converted",
  ]);
  assert.equal(attrs["ocr.provider"].length, 128);
  assert.equal(attrs["error.type"], undefined);
  assert.equal(attrs["latency.ms"], undefined);
});

test("withSpan runs the function and propagates results and errors", async () => {
  const value = await withSpan(
    "test.span",
    { "pipeline.step": "test", prompt: "must be dropped" },
    async () => 42,
  );
  assert.equal(value, 42);
  await assert.rejects(
    withSpan("test.fail", {}, async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
});

test("telemetry is disabled without a collector endpoint", async () => {
  const result = await initTelemetry();
  assert.equal(result.started, false);
  assert.match(result.reason ?? "", /OTEL_EXPORTER_OTLP_ENDPOINT/);
  await shutdownTelemetry();
});

test("metrics outside the allowlist are dropped without throwing", async () => {
  recordMetric("unknown.metric", 1);
  recordMetric("mediclarity.span.duration", 5, { "pipeline.step": "x", prompt: "secret" });
  recordMetric("mediclarity.span.duration", Number.NaN);
  recordCount("unknown.counter", 1);
  recordCount("mediclarity.webhook.failures", 1, {
    "pipeline.step": "stripe_webhook",
    "error.type": "processing",
  });
  await shutdownTelemetry();
});
