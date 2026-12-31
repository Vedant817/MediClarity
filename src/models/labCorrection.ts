import mongoose, { Schema } from "mongoose";

/**
 * Append-only user corrections to extracted lab values (Goal 5/7
 * extraction trust). Only confirmed edits appear in history. Legacy rows
 * without a state are committed. Before and after snapshots never change.
 * `before`/`after` are the displayed (canonical) value+unit at edit time.
 */
const LabCorrectionSchema = new Schema(
  {
    state: { type: String, enum: ["pending", "committed"], default: "committed" },
    labResultId: {
      type: Schema.Types.ObjectId,
      ref: "LabResult",
      required: true,
      index: true,
    },
    reportId: { type: Schema.Types.ObjectId, ref: "Report", required: true, index: true },
    userId: { type: String, required: true, index: true },
    before: {
      value: { type: Number, required: true },
      unit: { type: String, default: "" },
      test: { type: String },
    },
    after: {
      value: { type: Number, required: true },
      unit: { type: String, default: "" },
      test: { type: String },
    },
    /** C03: client per-edit idempotency key (absent on legacy rows). */
    operationKey: { type: String, trim: true },
    /** C03: sha256 of the submitted {value, unit} for key-reuse detection. */
    fingerprint: { type: String },
  },
  { timestamps: true },
);

// One correction per (user, lab, operation key); legacy rows without a
// key are outside the partial index.
LabCorrectionSchema.index(
  { userId: 1, labResultId: 1, operationKey: 1 },
  { unique: true, partialFilterExpression: { operationKey: { $type: "string" } } },
);

export type ILabCorrection = InstanceType<typeof mongoose.Model>;
const LabCorrection =
  mongoose.models.LabCorrection || mongoose.model("LabCorrection", LabCorrectionSchema);

export default LabCorrection;
