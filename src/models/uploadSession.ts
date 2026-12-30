import mongoose, { Schema } from "mongoose";

/**
 * Resumable-upload sessions (Goal 5/7): session metadata always lives
 * here in Mongo. Chunk BYTES live either in UploadChunk docs ("mongo",
 * the default and every pre-existing session) or, when the session was
 * created under STORAGE_PROVIDER=s3, as objects in the S3 bucket under
 * uploads/<sessionId>/<index>.part ("s3", see lib/storage.ts). The
 * stored storageBackend field - never the live env - routes chunk
 * writes, assembly, and cleanup, so changing provider cannot strand
 * an in-flight session.
 */
const UploadSessionSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    filename: { type: String, required: true, maxlength: 260 },
    mimeType: { type: String, required: true },
    totalSize: { type: Number, required: true, min: 1 },
    chunkSize: { type: Number, required: true, min: 1 },
    chunkCount: { type: Number, required: true, min: 1 },
    received: { type: [Number], default: [] },
    storageBackend: { type: String, enum: ["mongo", "s3"], default: "mongo" },
    completedHash: { type: String, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
UploadSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "sessionTtl" });

const UploadChunkSchema = new Schema(
  {
    sessionId: { type: Schema.Types.ObjectId, ref: "UploadSession", required: true, index: true },
    userId: { type: String, required: true, index: true },
    index: { type: Number, required: true, min: 0 },
    data: { type: Buffer, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
UploadChunkSchema.index({ sessionId: 1, index: 1 }, { unique: true, name: "sessionChunk" });
UploadChunkSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "chunkTtl" });

export const UploadSession =
  mongoose.models.UploadSession || mongoose.model("UploadSession", UploadSessionSchema);
export const UploadChunk =
  mongoose.models.UploadChunk || mongoose.model("UploadChunk", UploadChunkSchema);
export default UploadSession;
