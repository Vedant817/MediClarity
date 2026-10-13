// T0.6 - fail fast on an invalid environment instead of at first request.
// Runs in the Node.js runtime only; the edge runtime has no process env.
// NEXT_RUNTIME is a Next.js-provided switch, not application configuration, so
// it is the one process.env read allowed here (enforced in eslint.config.mjs).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { assertProductionReady } = await import("./lib/env");
  try {
    assertProductionReady();
  } catch (error) {
    // Fail the boot loudly and with the full reason list; never log values.
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    // Next.js 15 converts a throw here into a non-fatal unhandled rejection: the
    // server stays alive, keeps the port bound, and answers every request with
    // 500. A container platform would see a live listener and never roll back, so
    // an invalid production configuration must terminate the process explicitly.
    process.exit(1);
  }
}
