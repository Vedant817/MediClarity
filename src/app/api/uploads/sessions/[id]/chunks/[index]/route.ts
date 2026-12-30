import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { tenantRepos } from "@/server/repositories";
import { chunkObjectKey, s3ChunkObjectStore, sessionChunkBackend } from "@/lib/storage";

export const runtime = "nodejs";

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string; index: string }> },
) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { id, index: rawIndex } = await context.params;
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      return NextResponse.json({ error: "Upload session not found" }, { status: 404 });
    }
    if (!/^\d+$/.test(rawIndex)) {
      return NextResponse.json({ error: "Invalid chunk index" }, { status: 400 });
    }
    const index = Number.parseInt(rawIndex, 10);
    if (!Number.isSafeInteger(index) || index < 0) {
      return NextResponse.json({ error: "Invalid chunk index" }, { status: 400 });
    }
    await connectDB();
    const session = await tenantRepos(userId).uploadSessions.findOne({ _id: id, userId });
    if (!session || session.expiresAt < new Date()) {
      return NextResponse.json({ error: "Upload session not found or expired" }, { status: 404 });
    }
    if (session.completedHash) {
      return NextResponse.json({ error: "Upload already completed" }, { status: 409 });
    }
    if (index >= session.chunkCount) {
      return NextResponse.json({ error: "Chunk index out of range" }, { status: 400 });
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > session.chunkSize + 1024) {
      return NextResponse.json({ error: "Chunk size out of bounds" }, { status: 413 });
    }
    const data = new Uint8Array(await request.arrayBuffer());
    if (data.byteLength === 0 || data.byteLength > session.chunkSize + 1024) {
      return NextResponse.json({ error: "Chunk size out of bounds" }, { status: 413 });
    }
    if (sessionChunkBackend(session) === "s3") {
      // Bytes go to the bucket BEFORE the index is marked received
      // below: a crash in between leaves an unmarked object that a
      // retry PUT overwrites at the same key (cleanup deletes the full
      // index range, so it can never orphan - see upload-session.ts).
      await s3ChunkObjectStore.put(chunkObjectKey(id, index), data);
    } else {
      await tenantRepos(userId).uploadChunks.updateOne(
        { sessionId: session._id, index, userId },
        { $set: { data: Buffer.from(data), expiresAt: session.expiresAt } },
        { upsert: true, setDefaultsOnInsert: true },
      );
    }
    const updatedSession = await tenantRepos(userId)
      .uploadSessions.findOneAndUpdate(
        { _id: session._id, userId },
        { $addToSet: { received: index } },
        { new: true },
      )
      .select({ received: 1, chunkCount: 1 })
      .lean<{ received?: number[]; chunkCount: number }>();
    const received = [...(updatedSession?.received ?? [index])].sort((a, b) => a - b);
    return NextResponse.json({
      received,
      chunkCount: updatedSession?.chunkCount ?? session.chunkCount,
    });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
