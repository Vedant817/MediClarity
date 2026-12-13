// P5 T5.3 — OpenTelemetry tracing and metrics, PHI-safe by construction.
//
// Two rules matter more than the plumbing:
//   1. A span attribute can only be written from an allowlist of operational
//      keys, and an allowlisted string is still dropped if the T5.1 scrubber
//      would change it. Content never becomes an attribute.
//   2. Telemetry is off unless OTEL_EXPORTER_OTLP_ENDPOINT is configured. A
//      developer machine (and CI) must not pay an export attempt per request.
import {
  metrics,
  SpanStatusCode,
  trace,
  type Attributes,
  type Counter,
  type Histogram,
  type Span,
} from "@opentelemetry/api";

import { serverEnv } from "./env.ts";
import { scrubPii } from "./redact.ts";

/**
 * The only attribute keys a MediClarity span may carry. Keep this list about
 * operations, never content: no prompt, no lab name, no text.
 */
export const SPAN_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  "span.name",
  "pipeline.step",
  "pipeline.attempt",
  "report.pages",
  "ocr.provider",
  "llm.model",
  "tokens.in",
  "tokens.out",
  "latency.ms",
  "rows.count",
  "labs.count",
  "mapping.method",
  "unit.converted",
  "summary.guard.attempts",
  "summary.guard.fell_back",
  "http.method",
  "http.request.method",
  "http.route",
  "http.status_code",
  "http.response.status_code",
  "db.system",
  "db.operation",
  "cache.hit",
  "error.type",
  // GenAI semantic conventions (T5.4): metadata only, never content.
  "gen_ai.operation.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "gen_ai.token.type",
  "mediclarity.llm.task",
  "mediclarity.prompt.version",
]);

/** Metric names this product emits; anything else is dropped. */
export const METRIC_NAMES: ReadonlySet<string> = new Set([
  "mediclarity.span.duration",
  "mediclarity.llm.tokens",
  "mediclarity.pipeline.rows",
  "mediclarity.webhook.failures",
]);

const MAX_ATTRIBUTE_LENGTH = 128;

/** A route pattern with dynamic segments removed. */
export function sanitizeRoute(route: string): string {
  const scrubbed = scrubPii(route ?? "").slice(0, 128);
  if (!scrubbed.startsWith("/")) return "/:redacted";
  return scrubbed.replace(/\/([^/\s]+)/g, (segment, part: string) => {
    const looksDynamic = /\d/.test(part) || part.length > 20 || /^[A-Za-z0-9_-]{12,}$/.test(part);
    return looksDynamic ? "/:id" : segment;
  });
}

/**
 * Filter arbitrary attributes down to safe ones. Unknown keys are dropped; a
 * string on an allowlisted key is dropped when it contains anything the PHI
 * scrubber would rewrite, then route/span-name shaped keys get their dynamic
 * segments removed, and everything is truncated.
 */
export function safeAttributes(input: Record<string, unknown>): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(input)) {
    if (!SPAN_ATTRIBUTE_KEYS.has(key)) continue;
    if (typeof value === "number") {
      if (Number.isFinite(value)) out[key] = value;
      continue;
    }
    if (typeof value === "boolean") {
      out[key] = value;
      continue;
    }
    if (typeof value === "string") {
      if (scrubPii(value) !== value) continue; // would leak PHI: drop it
      if (key === "http.route") out[key] = sanitizeRoute(value);
      else if (key === "span.name") out[key] = sanitizeSpanName(value);
      else out[key] = value.slice(0, MAX_ATTRIBUTE_LENGTH);
    }
  }
  return out;
}

const TRACER_NAME = "mediclarity";
const TRACER_VERSION = "1.0.0";

/**
 * Span names can embed raw paths from auto-instrumentation. HTTP spans reduce
 * to their method: the code-defined route pattern travels separately in the
 * allowlisted `http.route` attribute. Other names are scrubbed and bounded.
 */
export function sanitizeSpanName(name: string): string {
  const cleaned = scrubPii(name ?? "").slice(0, 128);
  const method = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/.exec(cleaned)?.[1];
  return method ?? cleaned;
}

type SpanLike = {
  name: string;
  attributes?: Attributes;
  events?: unknown[];
  links?: unknown[];
  status?: { code: number; message?: string };
  resource?: ResourceLike;
  [key: string]: unknown;
};

type ResourceLike = { attributes?: Record<string, unknown>; [key: string]: unknown };

/**
 * Resource attributes are attached to every span and metric. Only these may
 * leave: the OTel defaults also include the host name, the process command
 * line and anything a deployment puts in OTEL_RESOURCE_ATTRIBUTES.
 */
export const RESOURCE_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  "service.name",
  "service.namespace",
  "service.version",
  "deployment.environment",
  "telemetry.sdk.name",
  "telemetry.sdk.language",
  "telemetry.sdk.version",
  "process.runtime.name",
  "process.runtime.version",
  "host.arch",
  "os.type",
]);

export function safeResourceAttributes(input: Record<string, unknown> = {}): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(input)) {
    if (!RESOURCE_ATTRIBUTE_KEYS.has(key)) continue;
    if (typeof value === "string") {
      // Resource values are slugs by contract; anything with spaces or odd
      // punctuation is dropped rather than truncated into an ambiguous value.
      if (!/^[A-Za-z0-9._:/-]{1,64}$/.test(value)) continue;
      out[key] = value;
    } else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
  }
  return out;
}

function sanitizeResource(resource: ResourceLike): ResourceLike {
  return new Proxy(resource, {
    get(target, property) {
      if (property === "attributes") return safeResourceAttributes(target.attributes);
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * A span as it may leave the process: allowlisted attributes, no events, no
 * status message. A Proxy rather than a spread, because the exporter calls
 * prototype methods (`spanContext()`) and reads getters (`duration`) that a
 * plain-object copy would lose.
 */
export function sanitizeSpan<T extends SpanLike>(span: T): T {
  return new Proxy(span, {
    get(target, property) {
      if (property === "name") return sanitizeSpanName(target.name);
      if (property === "attributes") return safeAttributes(target.attributes ?? {});
      // Exception events can carry message text; the trace correlation lives in
      // the span context, which is random and kept.
      if (property === "events") return [];
      if (property === "links") return [];
      if (property === "status") return target.status ? { code: target.status.code } : undefined;
      if (property === "resource" && target.resource) return sanitizeResource(target.resource);
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

type DataPointLike = { attributes?: Attributes; [key: string]: unknown };
type ResourceMetricsLike = {
  resource?: ResourceLike;
  scopeMetrics?: Array<{
    metrics?: Array<{ dataPoints?: DataPointLike[]; [key: string]: unknown }>;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
};

/** Metric data points may only carry allowlisted attributes. */
export function sanitizeResourceMetrics<T extends ResourceMetricsLike>(input: T): T {
  return {
    ...input,
    resource: input.resource
      ? { ...input.resource, attributes: safeResourceAttributes(input.resource.attributes) }
      : input.resource,
    scopeMetrics: (input.scopeMetrics ?? []).map((scope) => ({
      ...scope,
      metrics: (scope.metrics ?? []).map((metric) => ({
        ...metric,
        dataPoints: (metric.dataPoints ?? []).map((point) => ({
          ...point,
          attributes: safeAttributes(point.attributes ?? {}),
        })),
      })),
    })),
  };
}
const histograms = new Map<string, Histogram>();
const counters = new Map<string, Counter>();

/** Record a metric only if its name is allowlisted. */
export function recordMetric(
  name: string,
  value: number,
  attributes: Record<string, unknown> = {},
): void {
  if (!METRIC_NAMES.has(name) || !Number.isFinite(value)) return;
  let histogram = histograms.get(name);
  if (!histogram) {
    histogram = metrics.getMeter(TRACER_NAME).createHistogram(name, {
      description: "MediClarity operational metric",
    });
    histograms.set(name, histogram);
  }
  histogram.record(value, safeAttributes(attributes));
}

/** Increment an allowlisted counter (e.g. a webhook failure). */
export function recordCount(
  name: string,
  value: number,
  attributes: Record<string, unknown> = {},
): void {
  if (!METRIC_NAMES.has(name) || !Number.isFinite(value)) return;
  let counter = counters.get(name);
  if (!counter) {
    counter = metrics.getMeter(TRACER_NAME).createCounter(name);
    counters.set(name, counter);
  }
  counter.add(value, safeAttributes(attributes));
}

/**
 * Run `fn` inside a span. Attributes are filtered before they reach the span,
 * the error message is never recorded (it may contain PHI) — only its type.
 */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, unknown>,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const tracer = trace.getTracer(TRACER_NAME, TRACER_VERSION);
  return tracer.startActiveSpan(name, { attributes: safeAttributes(attributes) }, async (span) => {
    const started = performance.now();
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.setAttribute("error.type", error instanceof Error ? error.name : "Error");
      throw error;
    } finally {
      const elapsed = performance.now() - started;
      span.setAttribute("latency.ms", Math.round(elapsed));
      recordMetric("mediclarity.span.duration", elapsed, {
        "span.name": name,
        ...attributes,
      });
      span.end();
    }
  });
}

type Sdk = { shutdown(): Promise<void> };
let sdk: Sdk | null = null;

function endpoint(): string | undefined {
  try {
    return serverEnv.OTEL_EXPORTER_OTLP_ENDPOINT;
  } catch {
    return undefined;
  }
}

/**
 * Start the SDK when a collector is configured. Returns what happened so the
 * boot path can log it without guessing.
 */
export async function initTelemetry(): Promise<{ started: boolean; reason?: string }> {
  // Self-hosted Langfuse (Goal 7/7) speaks OTLP traces at
  // <host>/api/public/otel/v1/traces with Basic auth (public:secret).
  // All spans still pass the sanitizing exporter below first, so the
  // zero-PHI attribute policy is identical on every backend.
  const langfuseHost = serverEnv.LANGFUSE_HOST?.replace(/\/+$/, "");
  const langfuseAuth =
    langfuseHost && serverEnv.LANGFUSE_PUBLIC_KEY && serverEnv.LANGFUSE_SECRET_KEY
      ? `Basic ${Buffer.from(`${serverEnv.LANGFUSE_PUBLIC_KEY}:${serverEnv.LANGFUSE_SECRET_KEY}`).toString("base64")}`
      : undefined;
  const genericBase = endpoint()?.replace(/\/+$/, "");
  const baseUrl =
    genericBase ?? (langfuseHost && langfuseAuth ? `${langfuseHost}/api/public/otel` : undefined);
  if (!baseUrl) {
    return { started: false, reason: "OTEL_EXPORTER_OTLP_ENDPOINT is not set" };
  }
  if (sdk) return { started: true, reason: "already started" };

  const [
    { NodeSDK },
    { OTLPTraceExporter },
    { OTLPMetricExporter },
    { PeriodicExportingMetricReader },
    { HttpInstrumentation },
    { MongoDBInstrumentation },
    { UndiciInstrumentation },
  ] = await Promise.all([
    import("@opentelemetry/sdk-node"),
    import("@opentelemetry/exporter-trace-otlp-http"),
    import("@opentelemetry/exporter-metrics-otlp-http"),
    import("@opentelemetry/sdk-metrics"),
    import("@opentelemetry/instrumentation-http"),
    import("@opentelemetry/instrumentation-mongodb"),
    import("@opentelemetry/instrumentation-undici"),
  ]);

  const traceExporter = new OTLPTraceExporter({
    url: `${baseUrl}/v1/traces`,
    ...(langfuseAuth && !genericBase ? { headers: { Authorization: langfuseAuth } } : {}),
  });
  const metricExporter = new OTLPMetricExporter({ url: `${baseUrl}/v1/metrics` });

  // Auto-instrumentation (http/undici/mongodb) produces spans and metrics whose
  // attributes were never written by this code. They are filtered at the
  // exporter boundary, which is the only place every span must pass.
  const sanitizingTraceExporter = {
    export(spans: SpanLike[], callback: (result: unknown) => void) {
      traceExporter.export(spans.map((span) => sanitizeSpan(span)) as never, callback as never);
    },
    shutdown: () => traceExporter.shutdown(),
    forceFlush: () => traceExporter.forceFlush(),
  };
  const sanitizingMetricExporter = {
    export(metricsData: ResourceMetricsLike, callback: (result: unknown) => void) {
      metricExporter.export(sanitizeResourceMetrics(metricsData) as never, callback as never);
    },
    shutdown: () => metricExporter.shutdown(),
    forceFlush: () => metricExporter.forceFlush(),
  };

  const nodeSdk = new NodeSDK({
    traceExporter: sanitizingTraceExporter as never,
    // Langfuse accepts traces only; metrics go to the generic OTLP endpoint.
    metricReaders: genericBase
      ? [
          new PeriodicExportingMetricReader({
            exporter: sanitizingMetricExporter as never,
          }),
        ]
      : [],
    instrumentations: [
      new HttpInstrumentation(),
      new MongoDBInstrumentation(),
      new UndiciInstrumentation(),
    ],
  });
  nodeSdk.start();
  sdk = nodeSdk;
  return { started: true };
}

/** Flush and stop the SDK (tests, graceful shutdown). */
export async function shutdownTelemetry(): Promise<void> {
  const current = sdk;
  sdk = null;
  histograms.clear();
  counters.clear();
  if (current) await current.shutdown();
}
