// Operator retry for partial account deletions (Goal 6/7, ADR-0024):
//   node --experimental-strip-types scripts/account/erase-user.mjs <userId>
// Safe to re-run: Clerk deletion is idempotent (404 = already gone) and
// every collection wipe is a no-op when already purged. Run only after
// verifying the userId belongs to the account being erased.
import mongoose from "mongoose";
import connectDB from "../../src/lib/db.ts";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { deleteUserAccount } from "../../src/lib/account-deletion.ts";

loadDotEnvIntoProcess();
const userId = process.argv[2];
if (!userId) {
  console.error("usage: erase-user.mjs <userId>");
  process.exit(2);
}
await connectDB();
const report = await deleteUserAccount(userId);
console.log(JSON.stringify(report, null, 2));
await mongoose.disconnect();
