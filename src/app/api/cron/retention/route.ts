// DPDP retention sweep endpoint, for a cron host (mirrors the reminders
// sweep pattern): fail-closed without RETENTION_SECRET, constant-time
// secret comparison, idempotent purge.
import { timingSafeEqual } from "node:crypto";
import { serverEnv } from "@/lib/env";
import { purgeExpiredReports, purgeExpiredUploadSessions } from "@/lib/retention";

export const runtime = "nodejs";

function sameSecret(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const secret = serverEnv.RETENTION_SECRET;
  if (!secret)
    return Response.json({ error: "Retention sweep is not configured" }, { status: 503 });
  if (!sameSecret(request.headers.get("x-retention-secret"), secret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await purgeExpiredReports();
  const uploadSessions = await purgeExpiredUploadSessions();
  return Response.json({ ...result, ...uploadSessions });
}
