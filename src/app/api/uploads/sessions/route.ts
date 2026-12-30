import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { allowedMimeTypes, MAX_REPORT_BYTES } from "@/lib/upload-security";
import { tenantRepos } from "@/server/repositories";
import { UPLOAD_SESSION_TTL_MS } from "@/lib/upload-session";
import { activeChunkBackend } from "@/lib/storage";

export const runtime = "nodejs";

const createSchema = z.object({
  filename: z.string().trim().min(1).max(260),
  mimeType: z.string().trim().min(1).max(80),
  size: z.number().int().min(1).max(MAX_REPORT_BYTES),
  chunkSize: z
    .number()
    .int()
    .min(64 * 1024)
    .max(2 * 1024 * 1024)
    .optional(),
});

export async function POST(request: Request) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid upload session", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    if (!allowedMimeTypes.has(parsed.data.mimeType.toLowerCase())) {
      return NextResponse.json(
        { error: "Only PDF, JPEG, PNG, WebP, HEIC or HEIF reports are supported" },
        { status: 400 },
      );
    }
    const chunkSize = parsed.data.chunkSize ?? 1024 * 1024;
    const chunkCount = Math.ceil(parsed.data.size / chunkSize);
    await connectDB();
    // Per-user staged-bytes cap (F-SU-30): without it an authenticated user
    // could park unlimited 15 MB blobs for 24h before any quota check.
    // Soft cap: check-then-create is non-atomic, so concurrent creates can
    // exceed it slightly - bounded by the 24h TTL and per-session size cap
    // (Tech delta M2, accepted).
    const active = await tenantRepos(userId)
      .uploadSessions.find({
        userId,
        expiresAt: { $gt: new Date() },
      })
      .select("totalSize")
      .lean();
    const stagedBytes = active.reduce((sum, s) => sum + s.totalSize, 0);
    if (active.length >= 5 || stagedBytes + parsed.data.size > 75 * 1024 * 1024) {
      return NextResponse.json(
        {
          error:
            "You have too many uploads in progress. Wait for one to finish (they expire after 24 hours), then try again.",
          code: "UPLOAD_SESSION_CAP",
        },
        { status: 429 },
      );
    }
    const session = await tenantRepos(userId).uploadSessions.create({
      userId,
      filename: parsed.data.filename,
      mimeType: parsed.data.mimeType,
      totalSize: parsed.data.size,
      chunkSize,
      chunkCount,
      received: [],
      // Recorded once, at creation: chunk writes, assembly, and cleanup
      // route by this stored field, so a later STORAGE_PROVIDER flip
      // cannot strand this session (see lib/storage.ts).
      storageBackend: activeChunkBackend(),
      expiresAt: new Date(Date.now() + UPLOAD_SESSION_TTL_MS),
    });
    return NextResponse.json(
      { sessionId: String(session._id), chunkCount, chunkSize },
      { status: 201 },
    );
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
