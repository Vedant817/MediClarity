import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { tenantRepos } from "@/server/repositories";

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
    const index = Number.parseInt(rawIndex, 10);
    if (!Number.isInteger(index) || index < 0) {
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
    await tenantRepos(userId).uploadChunks.updateOne(
      { sessionId: session._id, index, userId },
      { $set: { data: Buffer.from(data), expiresAt: session.expiresAt } },
      { upsert: true, setDefaultsOnInsert: true },
    );
    if (!session.received.includes(index)) {
      session.received.push(index);
      session.received.sort((a: number, b: number) => a - b);
      await session.save();
    }
    return NextResponse.json({ received: session.received, chunkCount: session.chunkCount });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
