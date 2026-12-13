// Resolve hook for operator scripts: maps `@/*` to `./src/*` (and adds
// extensions Node's ESM loader needs) WITHOUT swapping Clerk for the test
// stub — production operator scripts must call the real Clerk API.
// Paired with erase-user.mjs via module.register().
import { existsSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolvePath(here, "..", "..");

function fromAlias(specifier) {
  const target = resolvePath(repoRoot, "src", specifier.slice(2));
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`]) {
    if (existsSync(candidate)) return pathToFileURL(candidate).href;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const url = fromAlias(specifier);
    if (url) return { url, shortCircuit: true };
    throw new Error(`operator script: cannot resolve ${specifier} under src/`);
  }
  if (specifier.startsWith(".") && context.parentURL) {
    const base = new URL(specifier, context.parentURL);
    if (!existsSync(fileURLToPath(base))) {
      for (const suffix of [".ts", ".tsx"]) {
        const candidate = `${fileURLToPath(base)}${suffix}`;
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
  }
  return nextResolve(specifier, context);
}
