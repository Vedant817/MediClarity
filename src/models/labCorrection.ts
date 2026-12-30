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
    },
    after: {
      value: { type: Number, required: true },
      unit: { type: String, default: "" },
    },
  },
  { timestamps: true },
);

export type ILabCorrection = InstanceType<typeof mongoose.Model>;
const LabCorrection =
  mongoose.models.LabCorrection || mongoose.model("LabCorrection", LabCorrectionSchema);

export default LabCorrection;
