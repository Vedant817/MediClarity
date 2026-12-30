import mongoose, { Document, Schema } from "mongoose";

/** Indian GSTIN: state (2) + PAN + entity + check digit. */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export interface IBillingProfile extends Document {
  userId: string;
  legalName?: string;
  gstin?: string | null;
  address?: {
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  };
  createdAt?: Date;
  updatedAt?: Date;
}

const BillingProfileSchema = new Schema<IBillingProfile>(
  {
    userId: { type: String, required: true, unique: true, index: true },
    legalName: { type: String, trim: true, maxlength: 200 },
    // Optional: only a business needs one, and it is never required to bill.
    gstin: {
      type: String,
      trim: true,
      uppercase: true,
      default: null,
      validate: {
        validator: (value: string | null) => value == null || GSTIN_PATTERN.test(value),
        message: "GSTIN must be a valid 15-character Indian GST number",
      },
    },
    address: {
      line1: { type: String, trim: true, maxlength: 200 },
      line2: { type: String, trim: true, maxlength: 200 },
      city: { type: String, trim: true, maxlength: 100 },
      state: { type: String, trim: true, maxlength: 100 },
      postalCode: { type: String, trim: true, maxlength: 12 },
      country: { type: String, trim: true, maxlength: 2, default: "IN" },
    },
  },
  { timestamps: true },
);

export default mongoose.models.BillingProfile ??
  mongoose.model<IBillingProfile>("BillingProfile", BillingProfileSchema);
