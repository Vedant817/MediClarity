// DB restore from a backup directory (Goal 7/7):
//   node --experimental-strip-types scripts/ops/restore.mjs <backupDir> RESTORE
// Destructive: every collection in the dump is cleared and reloaded.
// Requires the literal RESTORE confirmation argument.
import { register } from "node:module";
import mongoose from "mongoose";

register("../account/alias-only.mjs", import.meta.url);

const { loadDotEnvIntoProcess } = await import("../../src/lib/dotenv.ts");
loadDotEnvIntoProcess(".env");

const { default: connectDB } = await import("../../src/lib/db.ts");
const { restoreDatabase } = await import("../../src/lib/backup.ts");

const [dir, confirm] = process.argv.slice(2);
if (!dir || confirm !== "RESTORE") {
  console.error("usage: restore.mjs <backupDir> RESTORE");
  process.exit(2);
}
await connectDB();
const result = await restoreDatabase(dir, { confirm });
const total = Object.values(result.restored).reduce((s, n) => s + n, 0);
console.log(
  `restore complete: ${total} documents across ${Object.keys(result.restored).length} collections`,
);
await mongoose.disconnect();
