import mongoose, { Schema } from "mongoose";

/**
 * Token bucket for the Lab API rate limit.
 *
 * One document per (API key, endpoint). `tokens` refills continuously at
 * `requestsPerMinute` and is capped at that same value, so a client can never
 * exceed the limit in any rolling minute - unlike the fixed minute window it
 * replaced, which allowed a full window just before and after a boundary.
 */
export interface IApiRateBucket {
  apiKeyId: mongoose.Types.ObjectId;
  endpoint: string;
  tokens: number;
  updatedAt: Date;
}

const ApiRateBucketSchema = new Schema<IApiRateBucket>({
  apiKeyId: { type: Schema.Types.ObjectId, ref: "ApiKey", required: true },
  endpoint: { type: String, required: true },
  tokens: { type: Number, required: true },
  updatedAt: { type: Date, required: true },
});

ApiRateBucketSchema.index({ apiKeyId: 1, endpoint: 1 }, { unique: true });

export default mongoose.models.ApiRateBucket ||
  mongoose.model<IApiRateBucket>("ApiRateBucket", ApiRateBucketSchema);
