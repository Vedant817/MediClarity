import { readdirSync } from "node:fs";
import { readFileSync } from "node:fs";

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...walk(`${dir}/${e.name}`));
    else if (/^route\.tsx?$/.test(e.name)) out.push(`${dir}/${e.name}`);
  }
  return out;
}
const fsRoutes = walk("src/app/api");
const doc = readFileSync("docs/architecture/ROUTES.md", "utf8");
const dataRows = doc.split("\n").filter((l) => /^\|\s*\d+\s*\|/.test(l)).length;
if (dataRows === fsRoutes.length) {
  console.log(`OK: ${dataRows} route rows == ${fsRoutes.length} route files`);
  process.exit(0);
} else {
  console.error(`MISMATCH: ${dataRows} route rows vs ${fsRoutes.length} route files`);
  process.exit(1);
}
