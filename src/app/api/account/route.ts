import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { NextResponse } from "next/server";
import { deleteUserAccount } from "@/lib/account-deletion";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const deleteBodySchema = z
  .object({
    // Explicit confirmation token: the wire format must say DELETE.
    confirm: z.literal("DELETE"),
  })
  .strict();

/**
 * DPDP erasure: permanently deletes the caller's account, stored files,
 * and all user-scoped records. Irreversible. Identity (Clerk) is deleted
 * first so a failure leaves everything retryable; see ADR-0024.
 */
export async function DELETE(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limit = rateLimit(`delete-account:${userId}`, { capacity: 3, refillPerMinute: 3 });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many deletion attempts. Please wait a moment.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const parsed = deleteBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Confirmation required: send {"confirm":"DELETE"}' },
      { status: 400 },
    );
  }
  try {
    const report = await deleteUserAccount(userId);
    return NextResponse.json({
      ...report,
      accountDeleted: report.failures.length === 0 && report.storageFailures === 0,
    });
  } catch (err) {
    logger.error(
      { errName: err instanceof Error ? err.name : "unknown" },
      "account deletion failed before purge",
    );
    return NextResponse.json(
      {
        error:
          "Account deletion could not complete. Retrying is safe — if it persists, contact support.",
        code: "DELETION_INCOMPLETE",
      },
      { status: 502 },
    );
  }
}
