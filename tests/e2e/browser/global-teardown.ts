// Playwright global teardown for the signed-in suite (gap D follow-up).
//
// Best-effort cleanup: deletes the synthetic e2e user this suite creates in
// the Clerk dev instance (per SysCrit delta minor - accounts should not
// persist silently). Find-or-create in global-setup recreates it next run.
// Failures warn and never fail the suite; without usable keys it no-ops.
// A dedicated Clerk dev instance for e2e remains the recommended setup;
// this teardown bounds the residue in any instance the keys point at.
import { clerkKeysStatus, e2eUserEmail, loadE2eEnv, safeErrorMessage } from "./e2e-env";

export default async function globalTeardown(): Promise<void> {
  loadE2eEnv();
  const status = clerkKeysStatus();
  if (!status.usable) return;
  const secretKey = process.env.CLERK_SECRET_KEY ?? "";
  const email = e2eUserEmail();
  if (!secretKey || !email) return;
  try {
    const listRes = await fetch(
      `https://api.clerk.com/v1/users?email_address=${encodeURIComponent(email)}`,
      { headers: { Authorization: `Bearer ${secretKey}` } },
    );
    if (!listRes.ok) return;
    const body = (await listRes.json()) as { data?: { id: string }[] } | { id: string }[];
    const users = Array.isArray(body) ? body : (body.data ?? []);
    for (const user of users) {
      await fetch(`https://api.clerk.com/v1/users/${user.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${secretKey}` },
      });
    }
    if (users.length > 0) {
      console.warn(`[e2e] teardown: deleted ${users.length} synthetic user(s) for ${email}`);
    }
  } catch (error) {
    console.warn(`[e2e] teardown cleanup skipped: ${safeErrorMessage(error)}`);
  }
}
