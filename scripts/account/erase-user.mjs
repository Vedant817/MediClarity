// Operator retry for partial account deletions (Goal 6/7, ADR-0024):
//   node --experimental-strip-types scripts/account/erase-user.mjs <userId>
// Safe to re-run: Clerk deletion is idempotent (404 = already gone) and
// every collection wipe is a no-op when already purged. Run only after
// verifying the userId belongs to the account being erased.
import { register } from "node:module";
import mongoose from "mongoose";

register("./alias-only.mjs", import.meta.url);

const { loadDotEnvIntoProcess } = await import("../../src/lib/dotenv.ts");
loadDotEnvIntoProcess(".env");

const { default: connectDB } = await import("../../src/lib/db.ts");
const { deleteUserAccount } = await import("../../src/lib/account-deletion.ts");

const userId = process.argv[2];
if (!userId) {
  console.error("usage: erase-user.mjs <userId>");
  process.exit(2);
}
await connectDB();

// REST deleter (no Clerk SDK dependency under bare Node): DELETE
// /v1/users/:id with the secret key; 404 surfaces as status=404 so the
// lib treats an already-deleted identity as idempotent success.
const { serverEnv } = await import("../../src/lib/env.ts");
async function deleteClerkUserRest(id) {
  const secret = serverEnv.CLERK_SECRET_KEY;
  if (!secret) throw new Error("CLERK_SECRET_KEY is not configured");
  const res = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${secret}` },
  });
  if (res.status === 404) {
    const err = new Error("Clerk user not found");
    err.status = 404;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`Clerk delete failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
}

const report = await deleteUserAccount(userId, { deleteClerkUser: deleteClerkUserRest });
console.log(JSON.stringify(report, null, 2));
await mongoose.disconnect();
