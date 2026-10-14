// T0.13 — apply the page authorisation guard to every server-rendered page that
// is not public.
//
// One-shot codemod. It is kept in scripts/ so the transformation is reviewable
// rather than hidden: run it, read the diff, delete it if it did something you
// did not expect.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();

// Pages a signed-out visitor may reach. Everything else requires a session.
const PUBLIC_PAGES = new Set([
  "src/app/page.tsx",
  "src/app/contact/page.tsx",
  "src/app/privacy/page.tsx",
  "src/app/terms/page.tsx",
  "src/app/(auth)/login/[[...path]]/page.tsx",
  "src/app/(auth)/signup/[[...path]]/page.tsx",
  // Share links are the one authenticated-data surface addressed by an
  // unguessable token rather than a session. It does its own authorisation.
  "src/app/share/[token]/page.tsx",
]);

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name === "page.tsx") out.push(full);
  }
  return out;
}

const pages = walk(join(root, "src", "app"));
const changed = [];
const skipped = [];

for (const file of pages) {
  const rel = relative(root, file).split("\\").join("/");
  if (PUBLIC_PAGES.has(rel)) {
    skipped.push(`${rel} (public by design)`);
    continue;
  }
  const before = readFileSync(file, "utf8");

  // Already guarded, or guards itself.
  if (/requireUser\(/.test(before)) {
    skipped.push(`${rel} (already guarded)`);
    continue;
  }
  if (/auth\(\)/.test(before)) {
    skipped.push(`${rel} (has its own auth call)`);
    continue;
  }
  // "use client" pages cannot call a server helper.
  if (/^\s*["']use client["']/m.test(before)) {
    skipped.push(`${rel} (client component)`);
    continue;
  }

  // Route path for the post-sign-in return, derived from the directory only.
  const routePath =
    "/" +
    rel
      .replace(/^src\/app/, "")
      .replace(/\/page\.tsx$/, "")
      .replace(/\/\[\.\.\.path\]|\/\[\.\.\.[^\]]*\]|\/\[[^\]]+\]/g, "")
      .replace(/\/\([^)]*\)/g, "")
      .replace(/\/+$/, "");

  // Insert the import after the last existing import line.
  const importLine = `import { requireUser } from "${routePath.startsWith("/(app)") || rel.includes("/(app)/") ? "../../lib/page-auth" : rel.split("/").length > 2 ? "../lib/page-auth" : "../lib/page-auth"}";`;
  const lastImport = before.lastIndexOf("\nimport ");
  const insertAt = lastImport === -1 ? 0 : before.indexOf("\n", lastImport + 1);

  // Add the guard as the first statement of the default export.
  const exportMatch =
    /export default async function (\w+)\(([^)]*)\) \{/s.exec(before) ??
    /export default function (\w+)\(([^)]*)\) \{/s.exec(before);

  if (!exportMatch) {
    skipped.push(`${rel} (no recognisable default export)`);
    continue;
  }

  let after = before.slice(0, insertAt) + "\n" + importLine + before.slice(insertAt);
  const guard = `\n  await requireUser("${routePath}");\n`;
  const anchor = exportMatch[0];
  const anchorIndex = after.indexOf(anchor);
  after =
    after.slice(0, anchorIndex + anchor.length) + guard + after.slice(anchorIndex + anchor.length);

  if (after !== before) {
    writeFileSync(file, after);
    changed.push(`${rel} -> requireUser("${routePath}")`);
  }
}

console.log("GUARDED:");
for (const c of changed) console.log(`  ${c}`);
console.log("\nSKIPPED:");
for (const s of skipped) console.log(`  ${s}`);
console.log(`\n${changed.length} guarded, ${skipped.length} skipped`);
