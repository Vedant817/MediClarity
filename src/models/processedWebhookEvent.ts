import mongoose, { Document, Schema } from "mongoose";

export const WEBHOOK_PROVIDERS = ["stripe", "razorpay"] as const;
export type WebhookProvider = (typeof WEBHOOK_PROVIDERS)[number];

export interface IProcessedWebhookEvent extends Document {
  provider: WebhookProvider;
  /** The provider's own event id (Stripe `event.id`, Razorpay header id). */
  eventId: string;
  type: string;
  /** The provider's event timestamp in seconds, when it has one. */
  created?: number;
  status: "processing" | "processed" | "failed";
  receivedAt: Date;
  processedAt?: Date | null;
  error?: string | null;
}

const ProcessedWebhookEventSchema = new Schema<IProcessedWebhookEvent>(
  {
    provider: { type: String, required: true, enum: WEBHOOK_PROVIDERS },
    eventId: { type: String, required: true },
    type: { type: String, required: true },
    created: Number,
    status: {
      type: String,
      required: true,
      enum: ["processing", "processed", "failed"],
      default: "processing",
    },
    receivedAt: { type: Date, required: true, default: Date.now },
    processedAt: { type: Date, default: null },
    error: { type: String, default: null },
  },
  { timestamps: true },
);

// The unique pair is the idempotency: a duplicate delivery loses the insert.
ProcessedWebhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
ProcessedWebhookEventSchema.index({ receivedAt: -1 });

export default mongoose.models.ProcessedWebhookEvent ??
  mongoose.model<IProcessedWebhookEvent>("ProcessedWebhookEvent", ProcessedWebhookEventSchema);
