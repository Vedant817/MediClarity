// T0.6 - fail fast on an invalid environment instead of at first request.
// Runs in the Node.js runtime only; the edge runtime has no process env.
// NEXT_RUNTIME is a Next.js-provided switch, not application configuration, so
// it is the one process.env read allowed here (enforced in eslint.config.mjs).
//
// The failure path is a dynamic import of production-boot.ts, not inline code,
// so this file contains no Node API for the edge compiler to reject.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { assertProductionReady } = await import("./lib/env");
  const { failProductionBoot } = await import("./lib/production-boot");
  try {
    assertProductionReady();
  } catch (error) {
    failProductionBoot(error instanceof Error ? error.message : String(error));
  }
}
