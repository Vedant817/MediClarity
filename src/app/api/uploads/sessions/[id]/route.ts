import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { assembleUploadSession, discardS3SessionChunks } from "@/lib/upload-session";
import { validateReportFile } from "@/lib/upload-security";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, context: Ctx) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    await connectDB();
    const { id } = await context.params;
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      return NextResponse.json({ error: "Upload session not found" }, { status: 404 });
    }
    const session = await tenantRepos(userId).uploadSessions.findOne({ _id: id, userId }).lean();
    if (!session || session.expiresAt < new Date()) {
      return NextResponse.json({ error: "Upload session not found or expired" }, { status: 404 });
    }
    return NextResponse.json({
      sessionId: String(session._id),
      received: session.received,
      chunkCount: session.chunkCount,
      chunkSize: session.chunkSize,
      complete: session.received.length >= session.chunkCount,
    });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

// Release an owned upload session and its staged chunks so a cancelled
// upload stops counting against the 5-session cap in the collection POST.
// Authenticated + owner-scoped like GET/POST above; siblings have no
// rate limit (only the create cap), so none here either - a DELETE only
// ever frees a slot. Unknown, other-user, malformed, or already-released
// ids are 404 (same as GET/POST unknown) - the effect is idempotent and
// existence of another user's session is never revealed. Expired owned
// sessions are deleted too (GET would 404 them, but releasing clears the
// leftover doc/chunks opportunistically). Completed sessions may also be
// released by their owner before ingest.
export async function DELETE(_req: Request, context: Ctx) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    await connectDB();
    const { id } = await context.params;
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      return NextResponse.json({ error: "Upload session not found" }, { status: 404 });
    }
    const session = await tenantRepos(userId).uploadSessions.findOne({ _id: id, userId }).lean();
    if (!session) {
      return NextResponse.json({ error: "Upload session not found" }, { status: 404 });
    }
    // S3-staged chunks first (no-op unless the session recorded the s3
    // backend): once the Mongo session doc is gone nothing can route a
    // retry here, so a failed bucket delete is logged, not surfaced -
    // the session is released either way. Mongo deletes stay
    // authoritative and still throw to the 500 below on failure.
    await discardS3SessionChunks(session).catch((err) =>
      logger.warn({ err, sessionId: id }, "Failed to delete staged S3 upload chunks on release"),
    );
    await Promise.all([
      tenantRepos(userId).uploadChunks.deleteMany({ sessionId: session._id, userId }),
      tenantRepos(userId).uploadSessions.deleteOne({ _id: session._id, userId }),
    ]);
    return NextResponse.json({ sessionId: id, released: true });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(_req: Request, context: Ctx) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    await connectDB();
    const { id } = await context.params;
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      return NextResponse.json({ error: "Upload session not found" }, { status: 404 });
    }
    const assembled = await assembleUploadSession(id, userId);
    if (!assembled) {
      const session = await tenantRepos(userId).uploadSessions.findOne({ _id: id, userId }).lean();
      if (!session)
        return NextResponse.json({ error: "Upload session not found" }, { status: 404 });
      const missing = Array.from({ length: session.chunkCount }, (_, i) => i).filter(
        (i) => !session.received.includes(i),
      );
      if (missing.length === 0) {
        // All chunks received but assembly failed: expired sessions are
        // simply gone; anything else is a size mismatch that can never
        // complete by resuming - say so plainly (422, not a misleading
        // 409 with an empty missing list) and free the staged bytes
        // (F-SU-27).
        if (session.expiresAt < new Date()) {
          return NextResponse.json(
            { error: "Upload session not found or expired" },
            { status: 404 },
          );
        }
        await Promise.allSettled([
          tenantRepos(userId).uploadChunks.deleteMany({ sessionId: session._id, userId }),
          tenantRepos(userId).uploadSessions.deleteOne({ _id: session._id, userId }),
          discardS3SessionChunks(session),
        ]);
        return NextResponse.json(
          {
            error:
              "The uploaded pieces do not add up to the original file — please upload the report again.",
            code: "UPLOAD_SIZE_MISMATCH",
          },
          { status: 422 },
        );
      }
      return NextResponse.json(
        { error: "Upload is incomplete", code: "UPLOAD_INCOMPLETE", missing },
        { status: 409 },
      );
    }
    // Validate the assembled bytes exactly like a direct upload.
    try {
      await validateReportFile(
        new File([assembled.bytes], assembled.session.filename, {
          type: assembled.session.mimeType,
        }),
      );
    } catch (err) {
      // Terminal: an invalid assembled file can never become valid by
      // resuming (F-SU-30) - free the staged bytes immediately.
      await Promise.allSettled([
        tenantRepos(userId).uploadChunks.deleteMany({ sessionId: assembled.session._id, userId }),
        tenantRepos(userId).uploadSessions.deleteOne({ _id: assembled.session._id, userId }),
        discardS3SessionChunks(assembled.session),
      ]);
      return NextResponse.json(
        {
          error: err instanceof Error ? err.message : "Invalid assembled file",
          code: "INVALID_FILE",
        },
        { status: 400 },
      );
    }
    await tenantRepos(userId).uploadSessions.updateOne(
      { _id: assembled.session._id, userId },
      { $set: { completedHash: assembled.fileHash } },
    );
    return NextResponse.json({ fileHash: assembled.fileHash, size: assembled.bytes.byteLength });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
