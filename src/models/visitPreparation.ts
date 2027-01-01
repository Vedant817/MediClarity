import mongoose, { Schema } from "mongoose";

/**
 * F03 doctor-visit preparation draft. Private by construction:
 * `concerns`/`notes` are the patient's own words and are NEVER sent
 * to the packet builder (only exported questions are). Selected
 * reports are resolved fresh at packet time, and `packetVersions`
 * records each report's labsVersion at save so staleness is honest.
 */
export type VisitQuestion = {
  id: string;
  text: string;
  discussed: boolean;
  sourceEvidence?: unknown;
};

const VisitPreparationSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    /** F01: subject profile this draft prepares for (null = account holder self). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment", default: null },
    title: { type: String, trim: true, maxlength: 120 },
    visitDate: { type: String, trim: true, maxlength: 10 },
    reportIds: [{ type: Schema.Types.ObjectId, ref: "Report" }],
    concerns: { type: String, trim: true, maxlength: 1000 },
    notes: { type: String, trim: true, maxlength: 4000 },
    consultationNotes: { type: String, trim: true, maxlength: 4000 },
    questions: {
      type: [
        {
          _id: false,
          id: { type: String, required: true, maxlength: 64 },
          text: { type: String, required: true, trim: true, maxlength: 500 },
          discussed: { type: Boolean, default: false },
          sourceEvidence: { type: Schema.Types.Mixed },
        },
      ],
      default: [],
    },
    followUp: {
      type: new Schema(
        {
          text: { type: String, trim: true, maxlength: 300 },
          day: { type: String, trim: true, maxlength: 10 },
          approved: { type: Boolean, default: false },
        },
        { _id: false },
      ),
      required: false,
    },
    packetVersions: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ["draft", "completed"], default: "draft" },
  },
  { timestamps: true },
);

VisitPreparationSchema.index({ userId: 1, updatedAt: -1 });

export type IVisitPreparation = InstanceType<typeof mongoose.Model>;
const VisitPreparation =
  mongoose.models.VisitPreparation || mongoose.model("VisitPreparation", VisitPreparationSchema);

export default VisitPreparation;
