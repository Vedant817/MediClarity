import mongoose, { Schema } from "mongoose";

export const SUPPORTED_LOCALES = [
  "en",
  "hi",
  "pa",
  "bn",
  "ta",
  "te",
  "mr",
  "gu",
  "kn",
  "ml",
] as const;
export const REGION_PROFILES = ["GLOBAL", "IN", "US", "EU", "GCC"] as const;

const UserPreferenceSchema = new Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    locale: { type: String, enum: SUPPORTED_LOCALES, default: "en" },
    regionProfile: { type: String, enum: REGION_PROFILES, default: "GLOBAL" },
    dateFormat: {
      type: String,
      enum: ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"],
      default: "YYYY-MM-DD",
    },
    /** P6 T6.10: the goal chosen in the first-run card (null until chosen). */
    onboardingGoal: {
      type: String,
      enum: ["understand_one", "track_condition", "family_member"],
      default: null,
    },
    /**
     * P6 T6.1 scope freeze: when true, the sidebar also shows the parked
     * destinations (voice, 3D Explain, care direction, appointments). Their
     * routes are always reachable; this only controls navigation.
     */
    labs: { type: Boolean, default: false },
    /**
     * Goal 6/7 DPDP retention: auto-delete reports older than this many
     * months (by report date). Null (default) = keep until the user
     * deletes them or erases the account.
     */
    reportRetentionMonths: { type: Number, default: null },
    /** Suite 9: large-text (elderly/low-vision) root scaling preference. */
    textSize: { type: String, enum: ["standard", "large"], default: "standard" },
    /** T08: trend series keys pinned by the user (device-independent). */
    pinnedSeriesKeys: { type: [String], default: [] },
    /** D03: shared-device privacy mode — idle-lock the signed-in area after inactivity. */
    privacyMode: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export default mongoose.models.UserPreference ||
  mongoose.model("UserPreference", UserPreferenceSchema);
