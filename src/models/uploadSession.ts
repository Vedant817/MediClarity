import mongoose, { Schema } from "mongoose";

/**
 * Resumable-upload sessions (Goal 5/7): chunks land in Mongo
 * (UploadChunk) until the assembled file is ingested or expires.
 * Single-instance beta store; a durable object-store staging area
 * can replace it without changing the session protocol.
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
