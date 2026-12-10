import mongoose, { Schema } from "mongoose";

export const BILLING_PLANS = ["free", "pro", "lab"] as const;
export type BillingPlan = (typeof BILLING_PLANS)[number];

const SubscriptionSchema = new Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    /** Which payment provider owns this subscription (T6.6). */
    provider: { type: String, enum: ["stripe", "razorpay"], default: "stripe" },
    stripeCustomerId: { type: String, unique: true, sparse: true, index: true },
    stripeSubscriptionId: { type: String, unique: true, sparse: true, index: true },
    razorpayCustomerId: { type: String, sparse: true, index: true },
    razorpaySubscriptionId: { type: String, sparse: true, index: true },
    stripePriceId: { type: String },
    plan: { type: String, enum: BILLING_PLANS, default: "free", required: true },
    status: { type: String, default: "inactive", required: true },
    currentPeriodEnd: { type: Date },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    /**
     * T2.13: the newest provider event timestamp applied. Older webhook
     * deliveries (which can arrive late) never overwrite newer state.
     */
    lastEventCreated: { type: Number },
  },
  { timestamps: true },
);

export default mongoose.models.Subscription || mongoose.model("Subscription", SubscriptionSchema);
