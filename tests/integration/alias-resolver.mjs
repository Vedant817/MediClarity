// Resolve hook paired with register.mjs. Runs inside Node's loader thread.
import { existsSync, statSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolvePath(here, "..", "..");

const STUBS = new Map([["@clerk/nextjs/server", resolvePath(here, "stubs", "clerk-auth.mjs")]]);

/** tsconfig's `@/*` maps to `./src/*`; add the extension Node needs. */
function fromAlias(specifier) {
  const target = resolvePath(repoRoot, "src", specifier.slice(2));
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`]) {
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile())
      return pathToFileURL(candidate).href;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  const stub = STUBS.get(specifier);
  if (stub) return { url: pathToFileURL(stub).href, shortCircuit: true, format: "module" };

  if (specifier.startsWith("@/")) {
    const url = fromAlias(specifier);
    if (url) return { url, shortCircuit: true };
    throw new Error(`integration test: cannot resolve ${specifier} under src/`);
  }

  // Extensionless relative imports inside src/ (e.g. "./env") are legal for
  // Next's bundler but not for Node's ESM loader.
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

  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    // Packages that ship subpath entry points without an `exports` map (Next
    // publishes `next/server.js` but declares no `./server` condition) are
    // resolvable by their bundler and not by Node. Try the file directly rather
    // than stubbing the real implementation.
    if (
      specifier.startsWith(".") ||
      specifier.startsWith("/") ||
      error.code !== "ERR_MODULE_NOT_FOUND"
    ) {
      throw error;
    }
    for (const suffix of [".js", ".mjs"]) {
      try {
        return await nextResolve(`${specifier}${suffix}`, context);
      } catch {
        // keep trying
      }
    }
    throw error;
  }
}
