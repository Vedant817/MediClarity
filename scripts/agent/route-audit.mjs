import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
function walk(dir, pattern) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(f, pattern));
    else if (pattern.test(e.name)) out.push(f);
  }
  return out;
}

const routes = walk(join(root, "src/app/api"), /^route\.tsx?$/);
const records = [];
for (const file of routes) {
  const rel = relative(root, file);
  const src = readFileSync(file, "utf8");
  const url = "/" + rel.replace(/^src\/app\//, "").replace(/\/route\.tsx?$/, "");
  const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"].filter(
    (m) =>
      new RegExp("export\\s+(async\\s+)?function\\s+" + m + "\\s*\\(").test(src) ||
      new RegExp("export\\s+const\\s+" + m + "\\b").test(src),
  );
  records.push({
    url,
    methods: methods.length ? methods : ["*"],
    readsAuth: /\bauth\s*\(/.test(src) || /requireUser|requireAdmin/.test(src),
    directModelImports: (src.match(/models\/[A-Za-z]+/g) || []).map((s) =>
      s.replace(/.*models\//, "models/"),
    ),
    hasRateLimit: /rate.?limit|quota/i.test(src),
    hasZod: /safeParse|\.parse\(/.test(src),
    callsLLM: /getLLM|summarizeReport|runOcr/i.test(src),
    hasTryCatch: /try\s*\{/.test(src),
    bodyDeref: /await\s+request\.json\(\)/.test(src),
    hasTenantFilter: /userId|orgId/i.test(src),
    sharesToken: url.includes("[token]") || src.includes("shareToken") || src.includes("token"),
    webhookSig: /verify.*signature|stripe.webhooks|constructEvent/i.test(src),
  });
}
writeFileSync(join(root, ".local-fixtures", "route-audit.json"), JSON.stringify(records, null, 2));

const md =
  "| # | URL | Methods | In-route auth | Models imported | Zod | Rate limit | Tenant filter | LLM | Try/Catch |\n|---|---|---|---|---|---|---|---|---|---|\n" +
  records
    .map(
      (r, i) =>
        "| " +
        (i + 1) +
        " | " +
        r.url +
        " | " +
        r.methods.join(",") +
        " | " +
        (r.readsAuth ? "yes" : "NO") +
        " | " +
        (r.directModelImports.join(", ") || "—") +
        " | " +
        (r.hasZod ? "yes" : "no") +
        " | " +
        (r.hasRateLimit ? "yes" : "no") +
        " | " +
        (r.hasTenantFilter ? "field" : "⚠ none") +
        " | " +
        (r.callsLLM ? "yes" : "no") +
        " | " +
        (r.hasTryCatch ? "yes" : "no") +
        " |",
    )
    .join("\n") +
  "\n";
writeFileSync(
  join(root, "docs", "architecture", "ROUTES.md"),
  "# Routes inventory (T0.10)\n\nAuto-generated skeleton from `src/app/api/**/route.ts` (35 routes). Edit carefully: this file's row count must equal the route count, verified by `scripts/agent/check-routes-coverage.mjs`.\n\n" +
    md +
    "\n## Legend\n- **In-route auth**: `auth()` (Clerk) or `requireUser`/`requireAdmin` server-side. Routes without it are protected only by middleware except `/api/webhooks/stripe` (signature), `/api/v1/structure` (API key), `/api/voice/context` (app token), and `/api/share/[token]` (share token).\n- **Tenant filter**: a route that does not reference userId/orgId has no visible tenant assertion in source; these must be verified per-route.\n- **Try/Catch**: missing means unhandled rejections become 500s.\n",
);
console.log("generated", records.length, "rows");
