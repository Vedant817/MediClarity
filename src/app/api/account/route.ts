import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { NextResponse } from "next/server";
import { deleteUserAccount } from "@/lib/account-deletion";
import { logger } from "@/lib/logger";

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
  const parsed = deleteBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Confirmation required: send {"confirm":"DELETE"}' },
      { status: 400 },
    );
  }
  try {
    const report = await deleteUserAccount(userId);
    return NextResponse.json({ ...report, accountDeleted: true });
  } catch (err) {
    logger.error(
      { errName: err instanceof Error ? err.name : "unknown" },
      "account deletion failed before purge",
    );
    return NextResponse.json(
      { error: "Account deletion could not start — nothing was deleted. Please retry." },
      { status: 502 },
    );
  }
}
