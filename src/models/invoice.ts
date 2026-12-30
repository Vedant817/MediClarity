import mongoose, { Schema } from "mongoose";

/**
 * Provider-native invoice snapshots (Goal 6/7): captured from Stripe
 * invoice.* events and Razorpay invoice entities, keyed by
 * (provider, providerInvoiceId) so redeliveries upsert instead of
 * duplicating. GST identity (GSTIN/legal name) is joined at read time
 * from BillingProfile so historical invoices track the current profile;
 * providers remain the system of record for the hosted documents.
 */
export interface IInvoice {
  userId: string;
  provider: "stripe" | "razorpay";
  providerInvoiceId: string;
  number?: string;
  status: string;
  amountMinor: number;
  currency: string;
  hostedUrl?: string;
  subscriptionId?: string;
  issuedAt: Date;
  updatedAt: Date;
}

const InvoiceSchema = new Schema<IInvoice>(
  {
    userId: { type: String, required: true, index: true },
    provider: { type: String, enum: ["stripe", "razorpay"], required: true },
    providerInvoiceId: { type: String, required: true },
    number: String,
    status: { type: String, required: true },
    amountMinor: { type: Number, required: true },
    currency: { type: String, required: true },
    hostedUrl: String,
    subscriptionId: String,
    issuedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

InvoiceSchema.index(
  { provider: 1, providerInvoiceId: 1 },
  { unique: true, name: "providerInvoice" },
);
InvoiceSchema.index({ userId: 1, issuedAt: -1 });

export default mongoose.models.Invoice || mongoose.model<IInvoice>("Invoice", InvoiceSchema);
