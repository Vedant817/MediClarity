import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { collectUserExport } from "@/lib/data-export";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * DPDP access/export: the caller's full data as a JSON download.
 * Human-readable per-report PDFs remain the doctor packet
 * (reports page -> Download packet); this endpoint is the complete
 * machine-readable bundle (unit of DPDP Article 15-style access).
 */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limit = rateLimit(`export:${userId}`, { capacity: 5, refillPerMinute: 5 });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many export requests. Please wait a moment.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const bundle = await collectUserExport(userId);
  return NextResponse.json(bundle, {
    headers: {
      "Content-Disposition": `attachment; filename="mediclarity-export-${userId}.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
