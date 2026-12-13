// Resumable upload assembly (Goal 5/7): turns a completed chunk
// session back into the original file bytes for the ingest pipeline.
import { createHash } from "node:crypto";
import { UploadChunk, UploadSession } from "@/models/uploadSession";

export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export async function assembleUploadSession(sessionId: string, userId: string) {
  // Malformed ids must not reach Mongoose: a CastError here surfaced as
  // an unhandled 500 at the ingest entry point (Tech recheck2 N6).
  if (!/^[0-9a-fA-F]{24}$/.test(sessionId)) return null;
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
