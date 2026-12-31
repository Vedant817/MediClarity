import mongoose, { Schema } from "mongoose";

/**
 * T07: patient-entered events on a trend series (visits, medication
 * changes as the user describes them). User-authored text only —
 * never inferred, never medical interpretation, always labelled as
 * the user's own note wherever shown.
 */
const TrendAnnotationSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    /** F01 subject profile (null = self/legacy, resolved at quarantine assign). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    /** F01 quarantine: subject ambiguous until the owner assigns one. */
    subjectQuarantined: { type: Boolean, default: false, index: true },
    seriesKey: { type: String, required: true, index: true },
    /** Calendar day the event belongs to (YYYY-MM-DD, user-entered). */
    day: { type: String, required: true },
    text: { type: String, required: true, trim: true, maxlength: 280 },
  },
  { timestamps: true },
);

TrendAnnotationSchema.index({ userId: 1, seriesKey: 1, day: 1 });

export type ITrendAnnotation = InstanceType<typeof mongoose.Model>;
const TrendAnnotation =
  mongoose.models.TrendAnnotation || mongoose.model("TrendAnnotation", TrendAnnotationSchema);

export default TrendAnnotation;
