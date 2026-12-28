import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

function listRoutePaths(dir, base = "/api") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listRoutePaths(full, `${base}/${entry.name}`));
    } else if (entry.name === "route.ts") {
      out.push(base);
    }
  }
  return out;
}

function extractMatcherPatterns(source, constName) {
  const start = source.indexOf(`const ${constName} = createRouteMatcher([`);
  assert.ok(start !== -1, `missing ${constName} in src/middleware.ts`);
  const end = source.indexOf("]);", start);
  assert.ok(end !== -1, `unterminated ${constName} in src/middleware.ts`);
  const block = source.slice(start, end);
  return Array.from(block.matchAll(/"([^"]+)"/g), (m) => m[1]);
}

function patternToRegex(pattern) {
  // Matches Next/Clerk createRouteMatcher glob-like `(.*)` patterns closely enough
  // to verify every route file in src/app/api is explicitly classified.
  const escaped = pattern
    .replace(/\(\.\*\)/g, "__WILDCARD__")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/__WILDCARD__/g, ".*");
  return new RegExp(`^${escaped}$`);
}

test("every API route is explicitly classified in src/middleware.ts matchers", () => {
  const middleware = readFileSync("src/middleware.ts", "utf8");
  const patterns = [
    ...extractMatcherPatterns(middleware, "unprotectedRoute"),
    ...extractMatcherPatterns(middleware, "routeAuthenticatedApi"),
  ].filter((p) => p.startsWith("/api"));
  const regexes = patterns.map(patternToRegex);

  const apiRoutes = listRoutePaths(path.join("src", "app", "api")).map((r) =>
    r.replace(/\[[^\]]+\]/g, "sample-id"),
  );
  const uncovered = apiRoutes.filter((route) => !regexes.some((re) => re.test(route)));
  assert.deepEqual(
    uncovered,
    [],
    `API routes missing from middleware matchers (would return HTML 404 on unauth/cron): ${uncovered.join(", ")}`,
  );
});
