import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const base = join(process.cwd(), "eval", "dataset", "files");
const files = readdirSync(base).filter((f) => /\.txt$/.test(f));
const schema = JSON.parse(
  readFileSync(join(process.cwd(), "eval", "dataset", "schema.json"), "utf8"),
);
console.log("golden-set records on disk:", files.length);
console.log("schema version:", schema.schema_version);
if (files.length < 1) process.exit(1);
