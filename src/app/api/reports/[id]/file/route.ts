import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { storage } from "@/lib/storage";
import { safeFetchDocument } from "@/lib/safe-fetch";
import { logger } from "@/lib/logger";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const MAX_BYTES = 20 * 1024 * 1024;
const INLINE_PROXY_CAP_BYTES = 4 * 1024 * 1024; // Stay safely under Vercel's 4.5 MB response cap.
const safeMimeTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

/**
 * Owner-only PDF stream for the source-highlight canvas (Goal 6/7).
 * The browser cannot fetch vendor file URLs directly (CORS blocks the
 * pdf.js render, silently degrading every highlight to the quote
 * fallback - QA1/QA2 measured), and S3 rows store an expiring presigned
 * URL. This route re-signs server-side when a storageId is known and
 * streams the bytes with private/no-store caching (or redirects to the
 * fresh short-lived signed URL when a file exceeds Vercel's 4.5 MB cap).
 *
 * SSRF posture (SysDesign M-6): the signed path fetches only a URL this
 * server just generated from configuration; redirects and legacy fileUrl
 * values go through safeFetchDocument (HTTPS-only, public-IP pinning,
 * redirects re-validated, bounded size/timeout).
 */
export async function GET(req: Request, context: Ctx) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  // F01 subject scope: originals are subject records — grantees read
  // only under an active grant for that subject.
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(req.url).searchParams.get("profile"));
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const report = await tenantRepos(subject.subjectOwnerUserId)
    .reports.findOne({ _id: id, userId: subject.subjectOwnerUserId, deletedAt: null })
    .select({ fileUrl: 1, storageId: 1, storageResourceType: 1, profileId: 1 })
    .lean<{
      fileUrl?: string;
      storageId?: string;
      storageResourceType?: string;
      profileId?: unknown;
    }>();
  if (!report || !profileMatchesSubject(report.profileId ?? null, subject)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const signed = report.storageId
      ? await storage.signedReadUrl(
          report.storageId,
          report.storageResourceType ? { resourceType: report.storageResourceType } : undefined,
        )
      : "";
    let bytes: Uint8Array;
    let contentType = "application/pdf";
    if (signed) {
      const upstream = await fetch(signed, {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get("location");
        if (!location) {
          return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
        }
        const redirectUrl = new URL(location, signed).toString();
        const doc = await safeFetchDocument(redirectUrl);
        bytes = doc.bytes;
        contentType = doc.contentType || contentType;
      } else {
        if (!upstream.ok || !upstream.body) {
          return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
        }
        const declaredLen = Number(upstream.headers.get("content-length"));
        if (Number.isFinite(declaredLen) && declaredLen > MAX_BYTES) {
          return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
        }
        if (Number.isFinite(declaredLen) && declaredLen > INLINE_PROXY_CAP_BYTES) {
          const upstreamBaseMime =
            (upstream.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
          await upstream.body.cancel().catch(() => {});
          if (!safeMimeTypes.has(upstreamBaseMime)) {
            return NextResponse.json({ error: "Unsupported report file type" }, { status: 415 });
          }
          return NextResponse.redirect(signed, {
            status: 302,
            headers: { "Cache-Control": "private, no-store" },
          });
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
      }
      if (bytes.byteLength > INLINE_PROXY_CAP_BYTES) {
        const baseMime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
        if (!safeMimeTypes.has(baseMime)) {
          return NextResponse.json({ error: "Unsupported report file type" }, { status: 415 });
        }
        return NextResponse.redirect(signed, {
          status: 302,
          headers: { "Cache-Control": "private, no-store" },
        });
      }
    } else if (report.fileUrl) {
      const doc = await safeFetchDocument(report.fileUrl);
      bytes = doc.bytes;
      contentType = doc.contentType || contentType;
    } else {
      return NextResponse.json({ error: "Stored file unavailable" }, { status: 404 });
    }
    const baseMime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    const isSafeInline = safeMimeTypes.has(baseMime);
    const headers: Record<string, string> = {
      "Content-Type": isSafeInline ? baseMime : "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (!isSafeInline) {
      headers["Content-Disposition"] = 'attachment; filename="report-file"';
    }
    return new NextResponse(Buffer.from(bytes), { headers });
  } catch (err) {
    logger.warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "report file proxy fetch failed",
    );
    return NextResponse.json({ error: "Stored file unavailable" }, { status: 502 });
  }
}
