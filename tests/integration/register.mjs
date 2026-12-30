// T0.9 — module resolution for integration tests.
//
// Node's ESM loader cannot resolve the two forms the app actually uses:
//   - the `@/*` path alias from tsconfig.json (every route and model uses it)
//   - `@clerk/nextjs/server`, which must be replaceable so identity can be
//     controlled from the test side
//
// This loader is registered only for `npm run test:integration`. It is not part
// of the build, and src/ must never import anything from tests/.
//
// Usage: node --import ./tests/integration/register.mjs --test tests/integration/*.test.mjs
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

register("./alias-resolver.mjs", pathToFileURL(import.meta.filename ?? import.meta.url));

export const projectRoot = resolve(import.meta.dirname, "..", "..");
