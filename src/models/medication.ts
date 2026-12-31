import mongoose, { Schema } from "mongoose";

export interface IMedication {
  userId: string;
  /** F01 subject profile; absent/null = account holder self. */
  profileId?: mongoose.Types.ObjectId | null;
  /** F01 quarantine: manual entry whose subject cannot be proven yet. */
  subjectQuarantined?: boolean;
  reportId?: mongoose.Types.ObjectId;
  name: string;
  dose?: string;
  frequency?: string;
  startDate?: Date;
  endDate?: Date;
  /**
   * M01: extracted mentions start "pending" (unconfirmed) and are
   * excluded from active counts, interaction scans, chat and visit
   * lists until the user confirms current/previous/incorrect.
   * Manual entries are born "active".
   */
  status: "active" | "stopped" | "pending";
  source: "ocr" | "manual";
  /** Exact name as extracted/printed (provenance for pending mentions). */
  printedText?: string;
  confirmedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const MedicationSchema = new Schema<IMedication>(
  {
    userId: { type: String, required: true, index: true },
    /** F01: subject profile this medicine record belongs to (null = self). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    reportId: { type: Schema.Types.ObjectId, ref: "Report", index: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    dose: { type: String, trim: true, maxlength: 100 },
    frequency: { type: String, trim: true, maxlength: 160 },
    startDate: Date,
    endDate: Date,
    status: {
      type: String,
      enum: ["active", "stopped", "pending"],
      default: "active",
      index: true,
    },
    source: { type: String, enum: ["ocr", "manual"], required: true },
    printedText: { type: String, trim: true, maxlength: 200 },
    confirmedAt: Date,
    subjectQuarantined: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);

MedicationSchema.index({ userId: 1, name: 1, status: 1 });

export default mongoose.models.Medication ||
  mongoose.model<IMedication>("Medication", MedicationSchema);
