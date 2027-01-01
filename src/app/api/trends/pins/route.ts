import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const pinSchema = z
  .object({
    seriesKey: z.string().trim().min(1).max(200),
  })
  .strict();

/** T08: the caller's pinned trend series (device-independent). */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const prefs = await tenantRepos(userId)
    .preferences.findOne({ userId })
    .select("pinnedSeriesKeys")
    .lean();
  return NextResponse.json({ pinnedSeriesKeys: prefs?.pinnedSeriesKeys ?? [] });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = pinSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid seriesKey" }, { status: 400 });
  }
  await connectDB();
  await tenantRepos(userId).preferences.updateOne(
    { userId },
    {
      $setOnInsert: { userId },
      $addToSet: { pinnedSeriesKeys: parsed.data.seriesKey },
    },
    { upsert: true },
  );
  const prefs = await tenantRepos(userId)
    .preferences.findOne({ userId })
    .select("pinnedSeriesKeys")
    .lean();
  return NextResponse.json({ pinnedSeriesKeys: prefs?.pinnedSeriesKeys ?? [] });
}

export async function DELETE(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = pinSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid seriesKey" }, { status: 400 });
  }
  await connectDB();
  await tenantRepos(userId).preferences.updateOne(
    { userId },
    { $pull: { pinnedSeriesKeys: parsed.data.seriesKey } },
  );
  const prefs = await tenantRepos(userId)
    .preferences.findOne({ userId })
    .select("pinnedSeriesKeys")
    .lean();
  return NextResponse.json({ pinnedSeriesKeys: prefs?.pinnedSeriesKeys ?? [] });
}
