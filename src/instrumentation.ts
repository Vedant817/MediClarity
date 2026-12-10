// T0.6 - fail fast on an invalid environment instead of at first request.
// Runs in the Node.js runtime only; the edge runtime has no process env.
// NEXT_RUNTIME is a Next.js-provided switch, not application configuration, so
// it is the one process.env read allowed here (enforced in eslint.config.mjs).
//
// The positive `=== "nodejs"` check is deliberate: Next.js statically replaces
// NEXT_RUNTIME per bundle, so the whole block is dead code in the edge build.
// Without that shape the OTel SDK (Node-only, with native-ish dependencies)
// would be pulled into the edge bundle and fail to compile.
//
// The failure paths are dynamic imports, not inline code, so this file contains
// no Node API for the edge compiler to reject.
import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertProductionReady } = await import("./lib/env");
    const { failProductionBoot } = await import("./lib/production-boot");
    try {
      assertProductionReady();
    } catch (error) {
      failProductionBoot(error instanceof Error ? error.message : String(error));
    }
    // P5: tracing and error tracking are opt-in through their endpoints and
    // must never stop the app from booting.
    try {
      const { initTelemetry } = await import("./lib/telemetry");
      await initTelemetry();
    } catch (error) {
      const { logger } = await import("./lib/logger");
      logger.warn({ err: error }, "Telemetry failed to start; continuing without it");
    }
    try {
      const { initErrorTracking } = await import("./lib/error-tracking");
      await initErrorTracking();
    } catch (error) {
      const { logger } = await import("./lib/logger");
      logger.warn({ err: error }, "Error tracking failed to start; continuing without it");
    }
  }
}

/**
 * Next 15 forwards uncaught server errors here. The Sentry SDK is reached only
 * in the Node runtime and only when a DSN is configured (inside the helper).
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { captureServerRequestError } = await import("./lib/error-tracking");
    await captureServerRequestError(error, request, context);
  }
};
