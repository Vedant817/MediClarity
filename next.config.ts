import { existsSync } from "node:fs";
import type { NextConfig } from "next";
import { serverEnv } from "./src/lib/env.ts";

// P6 T2.9: security headers.
//
// A nonce-based strict CSP is not used yet: a per-request nonce forces every
// page to render dynamically (including the marketing pages) and the browser
// e2e that would prove hydration still works needs real Clerk credentials
// (HA-006). The policy below is origin-restricted with 'unsafe-inline' for
// scripts, which Next's inline bootstrap requires without a nonce.
const isDevelopment = serverEnv.NODE_ENV === "development";

// Static files bypass route-level guards. Fail closed for stale working copies.
for (const id of ["stomach", "thyroid", "nose-sinus"]) {
  if (existsSync(`public/models/${id}.glb`)) {
    throw new Error(`Move ${id}.glb to output/atlas-review before running Next.js (HA-023).`);
  }
}

const CLERK = ["https://*.clerk.accounts.dev", "https://clerk.com", "https://*.clerk.com"];

// Voice agent WebSocket origin (live-QA find 2026-12-29): the agent
// connects to wss://<worker> but connect-src never allowed it, so voice
// sessions failed CSP before the mic prompt. Derive https+wss origins
// from the configured worker URL; malformed/unset config adds nothing
// (voice-auth fails closed at runtime with its own clear error).
function voiceConnectSrc(): string {
  const raw = serverEnv.CLOUDFLARE_VOICE_WORKER_URL?.trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return "";
    return ` ${url.origin} wss://${url.host}`;
  } catch {
    return "";
  }
}

// Allow browser redirects for >4 MB report files served from configured S3-compatible HTTPS storage.
function s3ConnectSrc(): string {
  const raw = serverEnv.S3_ENDPOINT?.trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return "";
    return ` ${url.origin}`;
  } catch {
    return "";
  }
}
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""} https://*.clerk.accounts.dev https://clerk.com https://*.clerk.com https://challenges.cloudflare.com https://js.stripe.com https://checkout.razorpay.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://res.cloudinary.com https://img.clerk.com https://*.clerk.accounts.dev",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  `connect-src 'self' ${CLERK.join(" ")} https://api.stripe.com https://api.razorpay.com https://lumberjack.razorpay.com https://res.cloudinary.com${s3ConnectSrc()} https://challenges.cloudflare.com${voiceConnectSrc()}`,
  "worker-src 'self' blob:",
  "frame-src https://js.stripe.com https://hooks.stripe.com https://api.razorpay.com https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const baseHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  // HSTS is ignored on plain-HTTP localhost, so it is safe to always send.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Camera for report capture; the microphone opens only on the voice routes
  // (the rule below overrides it there). Payment is same-origin.
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(), geolocation=(), payment=(self)",
  },
  // `same-origin-allow-popups` keeps Clerk and payment popups working.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

const nextConfig: NextConfig = {
  // Build-time typecheck relocated, not removed: the pre-commit hook
  // runs the full `npm run typecheck` (scripts/agent/git-hooks.mjs),
  // CI has a dedicated typecheck job, and the local gate sequence
  // includes it — the in-build duplicate cost 12-14s of every cold
  // build (diagnostic-measured 2026-12-25, ADR-0030). ESLint in
  // build stays (it covers unstaged files lint-staged cannot see).
  typescript: { ignoreBuildErrors: true },
  // Opt-in standalone bundle for the self-hosted Dockerfile (T9.10).
  // Leaves Vercel and default local builds unchanged.
  ...(serverEnv.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const } : {}),
  experimental: {
    // lucide-react's barrel module slows webpack resolution/parsing in
    // the compile phase; direct per-icon imports cut both (measured
    // 2026-12-25 build-profile trial; FLJS verified non-regressing).
    optimizePackageImports: ["lucide-react"],
    // Compile server+edge in parallel and collect build traces in
    // parallel with compilation (build-profile trial 2026-12-25:
    // traces phase measured 13-17s serial; see BENCHMARKS).
    parallelServerCompiles: true,
    parallelServerBuildTraces: true,
    webpackBuildWorker: true,
  },
  // This repository sits below another checkout with its own lockfile. Pin the
  // tracing boundary so production bundles cannot accidentally include parent
  // workspace files.
  outputFileTracingRoot: process.cwd(),
  // Guarantee Vercel serverless traces the pdf.js worker file used by
  // extractPdfTextLayer() for born-digital PDFs (live QA-18).
  outputFileTracingIncludes: {
    "/api/reports/ingest": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
    "/api/v1/structure": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
  webpack(config) {
    // pdf.js client worker as a static asset URL. Next's default asset
    // rules do not cover .mjs, so importing the worker file otherwise
    // resolves to the ESM module (no default export) and the source
    // highlight canvas silently degrades to the quote fallback
    // (measured by QA1 rerun2: render-error on every tap).
    config.module.rules.push({
      test: /pdf\.worker\.mjs$/,
      type: "asset/resource",
      generator: { filename: "static/media/[name].[hash][ext]" },
    });
    // jspdf lazily requires html2canvas/canvg only inside its unused
    // html()/svg() APIs (doctor packet uses text APIs only; verified in
    // src). Aliasing them empty drops ~93kB gz from the lazy packet chunk.
    config.resolve.alias = {
      ...config.resolve.alias,
      canvg: false,
      html2canvas: false,
    };
    return config;
  },
  // P5 T5.3: the OTel SDK must load as a real Node package (it reads the
  // runtime environment and patches modules); bundling it breaks both.
  // Live QA-18: pdfjs-dist must also stay external so its fake worker resolves
  // pdfjs-dist/legacy/build/pdf.worker.mjs on Vercel instead of failing inside
  // a webpack server chunk and degrading every born-digital PDF to OCR.
  serverExternalPackages: [
    "pdfjs-dist",
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-metrics",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/exporter-metrics-otlp-http",
    "@opentelemetry/instrumentation-http",
    "@opentelemetry/instrumentation-mongodb",
    "@opentelemetry/instrumentation-undici",
    "@sentry/nextjs",
  ],
  async headers() {
    return [
      { source: "/:path*", headers: baseHeaders },
      {
        // The microphone is only meaningful on the voice surfaces.
        source: "/dashboard/voice/:path*",
        headers: [{ key: "Permissions-Policy", value: "camera=(self), microphone=(self)" }],
      },
      {
        source: "/api/voice/:path*",
        headers: [{ key: "Permissions-Policy", value: "camera=(), microphone=(self)" }],
      },
      {
        // A share link is a capability: do not leak it to other origins.
        source: "/share/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
