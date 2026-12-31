import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { expiredReportsFilter, subtractMonths } from "@/lib/retention";

/**
 * D02 retention transparency: exactly which reports the daily sweep
 * would delete under the given (or stored) retention period, using
 * the same expired definition as the sweep itself. Already-fenced
 * reports are excluded — they are already being deleted.
 */
export async function GET(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const monthsParam = new URL(request.url).searchParams.get("months");
  await connectDB();
  let months: number | null = null;
  if (monthsParam !== null) {
    const parsed = Number(monthsParam);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 120) {
      return NextResponse.json({ error: "Invalid months" }, { status: 400 });
    }
    months = parsed;
  } else {
    const pref = await tenantRepos(userId)
      .preferences.findOne({ userId })
      .select("reportRetentionMonths")
      .lean();
    months = pref?.reportRetentionMonths ?? null;
  }
  if (!months) {
    return NextResponse.json({ months: null, cutoff: null, total: 0, upcoming: [] });
  }
  const cutoff = subtractMonths(new Date(), months);
  const filter = { ...expiredReportsFilter(userId, cutoff), deletedAt: null };
  const [total, upcoming] = await Promise.all([
    tenantRepos(userId).reports.countDocuments(filter),
    tenantRepos(userId)
      .reports.find(filter)
      .select("reportDate createdAt")
      .sort({ reportDate: 1, createdAt: 1 })
      .limit(100)
      .lean(),
  ]);
  return NextResponse.json({
    months,
    cutoff: cutoff.toISOString(),
    total,
    upcoming: upcoming.map((r) => ({
      id: String(r._id),
      reportDate: r.reportDate ? new Date(r.reportDate).toISOString() : null,
      createdAt: new Date(r.createdAt).toISOString(),
      basis: r.reportDate ? "report" : "upload",
    })),
  });
}
