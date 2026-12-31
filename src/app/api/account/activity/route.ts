import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/**
 * D03 owner activity view: the caller's own audit-chain events
 * (newest first, keyset by seq). Hash material and IP hashes are
 * never selected — this is a transparency view, not a chain export
 * (the full export remains in the data bundle).
 */
export async function GET(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const requestedLimit = Number(params.get("limit") ?? 50);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 100)
    : 50;
  const beforeSeqRaw = params.get("beforeSeq");
  const beforeSeq = beforeSeqRaw ? Number(beforeSeqRaw) : undefined;
  if (beforeSeqRaw !== null && (beforeSeq === undefined || !Number.isFinite(beforeSeq))) {
    return NextResponse.json({ error: "Invalid beforeSeq" }, { status: 400 });
  }
  await connectDB();
  const events = await tenantRepos(userId)
    .auditLogs.find({
      scope: userId,
      seq: { $exists: true, ...(beforeSeq ? { $lt: beforeSeq } : {}) },
    })
    .select("seq action resourceType resourceId metadata createdAt")
    .sort({ seq: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = events.length > limit;
  const page = hasMore ? events.slice(0, limit) : events;
  return NextResponse.json({
    events: page.map((e) => ({
      seq: e.seq,
      action: e.action,
      resourceType: e.resourceType ?? null,
      resourceId: e.resourceId ?? null,
      createdAt: e.createdAt ? new Date(e.createdAt as Date).toISOString() : null,
    })),
    nextBeforeSeq: hasMore ? (page[page.length - 1]?.seq ?? null) : null,
  });
}
