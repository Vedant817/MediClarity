import mongoose, { Schema } from "mongoose";

/**
 * Ephemeral idempotency claim for one web record-chat turn.
 *
 * The client sends a stable clientMessageId per turn. Before any inference
 * (budget spend) the route atomically claims (userId, clientId) here: the
 * unique index lets exactly one of two concurrent sends win. The loser
 * either replays the stored reply (state "done") or gets a retryable 409
 * while the winner is still processing — so a reconnect resend after a
 * dropped response can never double-consume inference or duplicate the
 * persisted pair. Documents TTL-expire minutes after creation; account
 * deletion wipes them explicitly as well.
 */
const ChatTurnClaimSchema = new Schema(
  {
    userId: { type: String, required: true },
    clientId: { type: String, required: true, maxlength: 64 },
    sessionId: { type: String },
    state: { type: String, enum: ["processing", "done"], default: "processing" },
    reply: { type: String, maxlength: 20000 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

ChatTurnClaimSchema.index({ userId: 1, clientId: 1 }, { unique: true, name: "userTurnClaim" });
ChatTurnClaimSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "claimTtl" });

export const ChatTurnClaim =
  mongoose.models.ChatTurnClaim || mongoose.model("ChatTurnClaim", ChatTurnClaimSchema);
export default ChatTurnClaim;
