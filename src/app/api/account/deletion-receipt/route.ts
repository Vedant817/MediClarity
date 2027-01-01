import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/** D05: the caller's latest account-closure receipt (counts/labels only, no PHI). */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const receipt = await tenantRepos(userId)
    .deletionReceipts.findOne({ userId })
    .sort({ createdAt: -1 })
    .lean();
  if (!receipt) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({
    receipt: {
      id: String(receipt._id),
      status: receipt.status,
      failures: receipt.failures ?? [],
      storageFailures: receipt.storageFailures ?? 0,
      clerkDeleted: receipt.clerkDeleted ?? false,
      deletedCounts: receipt.deletedCounts ?? {},
      createdAt: receipt.createdAt,
    },
  });
}
