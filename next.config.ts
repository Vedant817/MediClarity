import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // This repository sits below another checkout with its own lockfile. Pin the
  // tracing boundary so production bundles cannot accidentally include parent
  // workspace files.
  outputFileTracingRoot: process.cwd(),
  // P5 T5.3: the OTel SDK must load as a real Node package (it reads the
  // runtime environment and patches modules); bundling it breaks both.
  serverExternalPackages: [
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-metrics",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/exporter-metrics-otlp-http",
    "@opentelemetry/instrumentation-http",
    "@opentelemetry/instrumentation-mongodb",
    "@opentelemetry/instrumentation-undici",
    "@sentry/nextjs",
  ],
};

export default nextConfig;
