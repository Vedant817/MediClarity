// Terminate the process because the production configuration is invalid.
//
// This lives apart from instrumentation.ts on purpose. Next.js compiles that
// file for the edge runtime as well as node, and it statically rejects Node
// APIs such as process.exit there ("A Node.js API is used (process.exit at
// line: 18) which is not supported in the Edge Runtime"). Keeping the call
// here and importing it dynamically from the nodejs branch means the edge
// build never sees it, while the production boot still fails closed.
export function failProductionBoot(message: string): never {
  // Fail the boot loudly and with the full reason list; never log values.
  console.error(message);
  // Next.js 15 converts a throw in register() into a non-fatal unhandled
  // rejection: the server stays alive, keeps the port bound, and answers every
  // request with 500. A container platform would see a live listener and never
  // roll back, so an invalid production configuration must terminate the
  // process explicitly.
  process.exit(1);
}
