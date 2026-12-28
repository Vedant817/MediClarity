// P7 T7.7: validates the OpenAPI 3.1 Lab API contract against actual route files.
// Supports `--write` to materialize public/openapi.json (never drifts silently).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { labApiOpenApi } from "../../src/lib/openapi.ts";

const spec = labApiOpenApi();
if (spec.openapi !== "3.1.0") {
  throw new Error(`Expected OpenAPI 3.1.0, got ${spec.openapi}`);
}
if (!spec.info?.title || !spec.info?.version || !spec.paths || typeof spec.paths !== "object") {
  throw new Error("OpenAPI spec is missing required info or paths fields");
}

const missingRoutes = [];
for (const apiPath of Object.keys(spec.paths)) {
  const fsPath = apiPath.replace(/^\/+/, "").replace(/\{([^}]+)\}/g, "[$1]");
  const routeFile = join("src", "app", fsPath, "route.ts");
  if (!existsSync(routeFile)) {
    missingRoutes.push(`${apiPath} -> ${routeFile}`);
  }
}
if (missingRoutes.length > 0) {
  process.stderr.write(`OpenAPI drift — missing route files:\n- ${missingRoutes.join("\n- ")}\n`);
  process.exit(1);
}

const target = join("public", "openapi.json");
const serialized = `${JSON.stringify(spec, null, 2)}\n`;
if (process.argv.includes("--write")) {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, serialized, "utf8");
  process.stdout.write(`Wrote ${target} (${Object.keys(spec.paths).length} paths)\n`);
} else if (existsSync(target)) {
  const current = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
  if (current !== serialized) {
    process.stderr.write(
      `OpenAPI drift: ${target} differs from labApiOpenApi(). Run with --write.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(
    `OK: ${target} matches labApiOpenApi() (${Object.keys(spec.paths).length} paths)\n`,
  );
} else {
  process.stdout.write(`OK: ${Object.keys(spec.paths).length} OpenAPI paths map to route files\n`);
}
