import mongoose, { Schema } from "mongoose";

/**
 * F09 emergency information card (Stage 5 groundwork, ADR-0051).
 * Owner-confirmed data ONLY: allergies the owner explicitly
 * confirmed, emergency/clinician contacts, and specifically
 * selected notes. Confirmed medications are derived live at read
 * time, never copied onto the card, and unconfirmed (pending)
 * mentions can never populate it. One card per (user, subject).
 * No rendering/publication exists until clinical + privacy review.
 */
const AllergySchema = new Schema(
  {
    /** Allergy exactly as the owner entered/confirmed it. */
    printedText: { type: String, required: true, trim: true, maxlength: 300 },
    confirmedAt: { type: Date, required: true },
  },
  { _id: false },
);

const ContactSchema = new Schema(
  {
    name: { type: String, trim: true, maxlength: 200 },
    relationship: { type: String, trim: true, maxlength: 100 },
    /** Phone exactly as entered — display text, never dialed or validated here. */
    phonePrintedText: { type: String, trim: true, maxlength: 50 },
  },
  { _id: false },
);

const EmergencyCardSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    /** F01 subject profile (null = account holder self). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    allergies: { type: [AllergySchema], default: [] },
    emergencyContact: { type: ContactSchema, default: undefined },
    clinicianContact: { type: ContactSchema, default: undefined },
    /** Specifically selected free-text notes, owner-entered. */
    notesPrintedText: { type: String, trim: true, maxlength: 1000, default: null },
    /** Last owner confirmation of the whole card. */
    confirmedAt: { type: Date, required: true },
  },
  { timestamps: true },
);

EmergencyCardSchema.index({ userId: 1, profileId: 1 }, { unique: true, name: "userSubjectCard" });

export type IEmergencyCard = InstanceType<typeof mongoose.Model>;
const EmergencyCard =
  mongoose.models.EmergencyCard || mongoose.model("EmergencyCard", EmergencyCardSchema);

export default EmergencyCard;
