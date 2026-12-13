import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import Report from "@/models/report";
import { storage } from "@/lib/storage";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Owner-only PDF stream for the source-highlight canvas (Goal 6/7).
 * The browser cannot fetch vendor file URLs directly (CORS blocks the
 * pdf.js render, silently degrading every highlight to the quote
 * fallback - QA1/QA2 measured), and S3 rows store an expiring presigned
 * URL. This route re-signs server-side when a storageId is known and
 * streams the bytes with private/no-store caching.
 */
export async function GET(_req: Request, context: Ctx) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  const report = await Report.findOne({ _id: id, userId })
    .select({ fileUrl: 1, storageId: 1 })
    .lean();
  if (!report) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const signed = report.storageId ? await storage.signedReadUrl(report.storageId) : "";
  const target = signed || report.fileUrl;
  try {
    const upstream = await fetch(target);
    if (!upstream.ok || !upstream.body) {
      return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
    }
    return new NextResponse(upstream.body, {
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/pdf",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    logger.warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "report file proxy fetch failed",
    );
    return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
  }
}
