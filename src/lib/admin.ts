// Operator admin gate (Goal 7/7): an env allowlist of Clerk user ids.
// The admin console shows aggregate counts only — never user content.
import { serverEnv } from "./env.ts";

export function isAdminUser(userId: string | null | undefined): boolean {
  if (!userId) return false;
  const allowlist = (serverEnv.ADMIN_USER_IDS ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  return allowlist.includes(userId);
}
