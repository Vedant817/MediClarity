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

test("auto-instrumentation spans are filtered at the exporter boundary", async () => {
  const { sanitizeSpan } = await import("../src/lib/telemetry.ts");
  const span = sanitizeSpan({
    name: "GET /api/reports/68f3a1b2c9/share/AbC123",
    attributes: {
      "http.route": "/api/reports/:id/share/:token",
      "url.full": "https://app/api/reports/68f3a1b2c9/share/AbC123?x=1",
      "http.response.status_code": 500,
      "patient.name": "Asha",
    },
    events: [{ name: "exception", attributes: { "exception.message": "Asha 9876543210" } }],
    status: { code: 2, message: "failed for asha@example.in" },
  });
  // HTTP span names reduce to the method; the safe route pattern survives.
  assert.equal(span.name, "GET");
  assert.deepEqual(span.attributes, {
    "http.route": "/api/reports/:id/share/:token",
    "http.response.status_code": 500,
  });
  assert.deepEqual(span.events, []);
  assert.equal(span.status.message, undefined);
  assert.equal(span.status.code, 2);
});

test("metric data point attributes are filtered too", async () => {
  const { sanitizeResourceMetrics } = await import("../src/lib/telemetry.ts");
  const input = {
    scopeMetrics: [
      {
        metrics: [
          {
            dataPoints: [
              { attributes: { "http.route": "/x", "url.full": "https://x/123" }, value: 1 },
            ],
          },
        ],
      },
    ],
  };
  const out = sanitizeResourceMetrics(input);
  assert.deepEqual(out.scopeMetrics[0].metrics[0].dataPoints[0].attributes, { "http.route": "/x" });
  assert.equal(out.scopeMetrics[0].metrics[0].dataPoints[0].value, 1);
});

test("non-HTTP span names are scrubbed and bounded", async () => {
  const { sanitizeSpanName } = await import("../src/lib/telemetry.ts");
  assert.equal(sanitizeSpanName("chat qwen2.5:7b"), "chat qwen2.5:7b");
  assert.equal(sanitizeSpanName("mongodb.find"), "mongodb.find");
  assert.equal(sanitizeSpanName("contact 9876543210"), "contact [REDACTED:PHONE]");
  assert.equal(sanitizeSpanName("x".repeat(500)).length, 128);
});

test("sanitizeSpan keeps the ReadableSpan prototype contract", async () => {
  const { sanitizeSpan } = await import("../src/lib/telemetry.ts");
  class FakeSpan {
    constructor() {
      this.name = "GET /api/reports/68f3a1b2c9";
      this.attributes = { "http.route": "/api/reports/:id", "url.full": "https://x/68f3" };
      this.events = [{ name: "exception" }];
      this.links = [];
      this.status = { code: 2, message: "phi" };
    }
    spanContext() {
      return { traceId: "abc", spanId: "def" };
    }
    get duration() {
      return 42;
    }
  }
  const span = sanitizeSpan(new FakeSpan());
  // The exporter calls these: a spread copy would have lost them.
  assert.deepEqual(span.spanContext(), { traceId: "abc", spanId: "def" });
  assert.equal(span.duration, 42);
  assert.equal(span.name, "GET");
  assert.deepEqual(span.attributes, { "http.route": "/api/reports/:id" });
  assert.deepEqual(span.events, []);
  assert.equal(span.status.message, undefined);
});

test("resource attributes are filtered as well", async () => {
  const { sanitizeResourceMetrics, sanitizeSpan } = await import("../src/lib/telemetry.ts");
  const resource = {
    attributes: {
      "service.name": "mediclarity",
      "host.name": "founders-laptop",
      "process.command_args": "--secret-token=abc",
      "custom.tenant": "Asha",
    },
  };
  const span = sanitizeSpan({
    name: "GET",
    attributes: {},
    resource,
  });
  assert.deepEqual(span.resource.attributes, { "service.name": "mediclarity" });

  const metrics = sanitizeResourceMetrics({ resource, scopeMetrics: [] });
  assert.deepEqual(metrics.resource.attributes, { "service.name": "mediclarity" });

  // Even an allowlisted resource key is dropped if its value is not a slug.
  const dirty = sanitizeSpan({
    name: "GET",
    attributes: {},
    resource: { attributes: { "service.name": "Asha Verma clinic" } },
  });
  assert.deepEqual(dirty.resource.attributes, {});
});

test("a raw path cannot travel as http.route", async () => {
  const { safeAttributes } = await import("../src/lib/telemetry.ts");
  const attrs = safeAttributes({
    "http.route": "/api/reports/68f3a1b2c9/share/AbC123",
    "span.name": "GET /api/reports/68f3a1b2c9",
  });
  assert.equal(attrs["http.route"], "/api/reports/:id/share/:id");
  assert.equal(attrs["span.name"], "GET");
});
