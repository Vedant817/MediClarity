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
    console.error(error instanceof Error ? error.message : String(error));
    throw error;
  }
}
