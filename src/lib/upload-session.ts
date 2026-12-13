// Resumable upload assembly (Goal 5/7): turns a completed chunk
// session back into the original file bytes for the ingest pipeline.
import { createHash } from "node:crypto";
import { UploadChunk, UploadSession } from "@/models/uploadSession";

export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export async function assembleUploadSession(sessionId: string, userId: string) {
  const session = await UploadSession.findOne({ _id: sessionId, userId }).lean();
  if (!session) return null;
  if (session.expiresAt < new Date()) return null;
  if (session.received.length < session.chunkCount) return null;
  // Hydrated (not lean): lean mode returns BSON Binary for Buffer
  // paths, which Buffer.concat rejects (measured in integration test).
  const chunks = await UploadChunk.find({ sessionId: session._id, userId })
    .sort({ index: 1 })
    .select("data index");
  if (chunks.length !== session.chunkCount) return null;
  const bytes = new Uint8Array(Buffer.concat(chunks.map((c) => c.data)));
  if (bytes.byteLength !== session.totalSize) return null;
  const fileHash = createHash("sha256").update(bytes).digest("hex");
  return { session, bytes, fileHash };
}
