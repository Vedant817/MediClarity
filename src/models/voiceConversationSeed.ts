import mongoose, { Schema } from "mongoose";

/**
 * Ephemeral recent-conversation seed for one minted voice session.
 *
 * When a voice session is re-minted after a drop, the client may hand the
 * last few spoken turns to POST /api/voice/session so the resumed worker
 * session does not start blank. The seed is stored only under the minted
 * sessionId (un-guessable UUID) and is reachable solely through the signed
 * worker context fetch while the capability token is valid; the TTL index
 * deletes the document minutes later regardless. Turns are the patient's
 * own words from their own browser — never persisted beyond this window.
 */
const VoiceConversationSeedSchema = new Schema(
  {
    _id: { type: String, required: true },
    userId: { type: String, required: true, index: true },
    /** F01: subject profile the session was minted for (null = self/legacy). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    turns: {
      type: [
        {
          _id: false,
          role: { type: String, enum: ["user", "assistant"], required: true },
          content: { type: String, maxlength: 500, required: true },
        },
      ],
      default: [],
    },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
VoiceConversationSeedSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "seedTtl" });

export const VoiceConversationSeed =
  mongoose.models.VoiceConversationSeed ||
  mongoose.model("VoiceConversationSeed", VoiceConversationSeedSchema);
export default VoiceConversationSeed;
