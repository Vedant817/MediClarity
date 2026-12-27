import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { storage } from "@/lib/storage";
import { safeFetchDocument } from "@/lib/safe-fetch";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const MAX_BYTES = 20 * 1024 * 1024;

/**
 * Owner-only PDF stream for the source-highlight canvas (Goal 6/7).
 * The browser cannot fetch vendor file URLs directly (CORS blocks the
 * pdf.js render, silently degrading every highlight to the quote
 * fallback - QA1/QA2 measured), and S3 rows store an expiring presigned
 * URL. This route re-signs server-side when a storageId is known and
 * streams the bytes with private/no-store caching.
 *
 * SSRF posture (SysDesign M-6): the signed path fetches only a URL this
 * server just generated from configuration; the legacy fallback goes
 * through safeFetchDocument (HTTPS-only, public-IP pinning, redirects
 * re-validated, bounded size/timeout) because legacy fileUrl values
 * predate server-side URL control.
 */
export async function GET(_req: Request, context: Ctx) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  const report = await tenantRepos(userId)
    .reports.findOne({ _id: id, userId })
    .select({ fileUrl: 1, storageId: 1 })
    .lean();
  if (!report) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    const signed = report.storageId ? await storage.signedReadUrl(report.storageId) : "";
    let bytes: Uint8Array;
    let contentType = "application/pdf";
    if (signed) {
      const upstream = await fetch(signed, {
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (!upstream.ok || !upstream.body) {
        return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
      }
      const declaredLen = Number(upstream.headers.get("content-length"));
      if (Number.isFinite(declaredLen) && declaredLen > MAX_BYTES) {
        return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
      }
      const reader = upstream.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          await reader.cancel().catch(() => {});
          return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
        }
        chunks.push(value);
      }
      bytes = new Uint8Array(Buffer.concat(chunks, total));
      contentType = upstream.headers.get("content-type") ?? contentType;
    } else if (report.fileUrl) {
      const doc = await safeFetchDocument(report.fileUrl);
      bytes = doc.bytes;
      contentType = doc.contentType || contentType;
    } else {
      return NextResponse.json({ error: "Stored file unavailable" }, { status: 404 });
    }
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(bytes.byteLength),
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
