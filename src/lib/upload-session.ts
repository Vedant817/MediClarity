// Resumable upload assembly (Goal 5/7): turns a completed chunk
// session back into the original file bytes for the ingest pipeline.
//
// Chunk bytes live on the backend recorded on the session at creation
// (storageBackend, see lib/storage.ts): "mongo" sessions read
// UploadChunk docs exactly as before; "s3" sessions read per-chunk
// objects from the bucket while Mongo keeps only the metadata. The
// store is injectable so assembly can be unit-tested without S3.
import { createHash } from "node:crypto";
import { UploadChunk, UploadSession } from "@/models/uploadSession";
import {
  chunkObjectKey,
  s3ChunkObjectStore,
  sessionChunkBackend,
  type ChunkObjectStore,
} from "@/lib/storage";

export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

type ChunkSessionRef = {
  _id?: unknown;
  storageBackend?: string | null;
  chunkCount?: number;
};

/**
 * Delete a session's staged S3 chunk objects. No-op for mongo sessions
 * (their bytes are removed by the callers' UploadChunk deletes), so
 * mongo-mode cleanup sites stay byte-identical. Deletes the full
 * 0..chunkCount-1 key range, not just `received`, because a chunk PUT
 * writes its object before marking the index received - a crash in
 * between would otherwise orphan that one object. S3 deletes are
 * idempotent, so deleting never-written keys is harmless.
 */
export async function discardS3SessionChunks(
  session: ChunkSessionRef | null | undefined,
  store: ChunkObjectStore = s3ChunkObjectStore,
): Promise<void> {
  if (!session || sessionChunkBackend(session) !== "s3") return;
  const sessionId = String(session._id ?? "");
  const count = session.chunkCount ?? 0;
  if (!/^[0-9a-fA-F]{24}$/.test(sessionId) || !Number.isSafeInteger(count) || count < 0) {
    return;
  }
  await store.deleteMany(Array.from({ length: count }, (_, i) => chunkObjectKey(sessionId, i)));
}

export async function assembleUploadSession(
  sessionId: string,
  userId: string,
  store: ChunkObjectStore = s3ChunkObjectStore,
) {
  // Malformed ids must not reach Mongoose: a CastError here surfaced as
  // an unhandled 500 at the ingest entry point (Tech recheck2 N6).
  if (!/^[0-9a-fA-F]{24}$/.test(sessionId)) return null;
  const session = await UploadSession.findOne({ _id: sessionId, userId }).lean();
  if (!session) return null;
  if (session.expiresAt < new Date()) return null;
  if (session.received.length < session.chunkCount) return null;
  let bytes: Uint8Array;
  if (sessionChunkBackend(session) === "s3") {
    // Bytes are in the bucket; a missing object means the session is
    // not actually complete (e.g. deleted out of band) - same null the
    // mongo path returns for a wrong chunk count.
    const parts: Uint8Array[] = [];
    for (let i = 0; i < session.chunkCount; i++) {
      const part = await store.get(chunkObjectKey(sessionId, i));
      if (part === null) return null;
      parts.push(part);
    }
    bytes = new Uint8Array(Buffer.concat(parts));
  } else {
    // Hydrated (not lean): lean mode returns BSON Binary for Buffer
    // paths, which Buffer.concat rejects (measured in integration test).
    const chunks = await UploadChunk.find({ sessionId: session._id, userId })
      .sort({ index: 1 })
      .select("data index");
    if (chunks.length !== session.chunkCount) return null;
    bytes = new Uint8Array(Buffer.concat(chunks.map((c) => c.data)));
  }
  if (bytes.byteLength !== session.totalSize) return null;
  const fileHash = createHash("sha256").update(bytes).digest("hex");
  return { session, bytes, fileHash };
}
