// Automated DB backup (Goal 7/7):
//   node --experimental-strip-types scripts/ops/backup.mjs [backupDir]
// Writes gzipped collection dumps + manifest.json with sha256 checksums.
// Pair with a daily cron; store the directory off-host. Object storage
// bytes are backed up by the storage provider path (see ADR-0024).
import mongoose from "mongoose";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { backupDatabase } from "../../src/lib/backup.ts";

loadDotEnvIntoProcess();
const dir = process.argv[2] ?? `backups/${new Date().toISOString().slice(0, 10)}`;
const manifest = await backupDatabase(dir);
const total = Object.values(manifest.collections).reduce((s, c) => s + c.count, 0);
console.log(
  `backup written to ${dir}: ${total} documents across ${Object.keys(manifest.collections).length} collections`,
);
await mongoose.disconnect();
