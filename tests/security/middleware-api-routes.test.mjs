import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { PUBLIC_PATTERNS, ROUTE_AUTH_API_PATTERNS } from "../../src/lib/middleware-disposition.ts";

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

function patternToRegex(pattern) {
  // Matches Next/Clerk createRouteMatcher glob-like `(.*)` patterns closely enough
  // to verify every route file in src/app/api is explicitly classified.
  const escaped = pattern
    .replaceAll("(.*)", "__WILDCARD__")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("__WILDCARD__", ".*");
  return new RegExp(`^${escaped}$`);
}

test("every API route is explicitly classified in middleware disposition patterns", () => {
  const patterns = [...PUBLIC_PATTERNS, ...ROUTE_AUTH_API_PATTERNS].filter((p) =>
    p.startsWith("/api"),
  );
  const regexes = patterns.map(patternToRegex);

  const apiRoutes = listRoutePaths(path.join("src", "app", "api")).map((r) =>
    r.replace(/\[[^\]]+\]/g, "sample-id"),
  );
  const uncovered = apiRoutes.filter((route) => !regexes.some((re) => re.test(route)));
  assert.deepEqual(
    uncovered,
    [],
    `API routes missing from middleware patterns (would return HTML 404 on unauth/cron): ${uncovered.join(", ")}`,
  );
});
