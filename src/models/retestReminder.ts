import mongoose, { Document, Schema } from "mongoose";
import { RETEST_BUNDLES, RETEST_INTERVALS } from "@/lib/retest-schedule";

export interface IRetestReminder extends Document {
  userId: string;
  /** F01 subject profile; absent/null = account holder self. */
  profileId?: import("mongoose").Types.ObjectId | null;
  bundleId: string;
  /** Canonical analyte names followed by this reminder. */
  analytes: string[];
  intervalMonths: number;
  enabled: boolean;
  /** The due day already notified, so a retry never double-sends. */
  lastSentFor?: string | null;
  lastSentAt?: Date | null;
  /** A send in progress; stale claims are retried after an hour. */
  pendingSend?: { dueDay: string; claimedAt: Date } | null;
  /**
   * N01 per-analyte state: { [analyte]: { sentFor?: dueDay notified,
   * anchorOverride?: YYYY-MM-DD manual completion anchor,
   * snoozedUntil?: YYYY-MM-DD } }. Stored as Mixed (keys are analyte
   * names); every write goes through the reminders actions route.
   */
  analyteState?: Record<
    string,
    { sentFor?: string; anchorOverride?: string; snoozedUntil?: string }
  > | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const RetestReminderSchema = new Schema<IRetestReminder>(
  {
    userId: { type: String, required: true, index: true },
    /** F01: subject profile this reminder's clock belongs to (null = self). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    bundleId: {
      type: String,
      required: true,
      enum: RETEST_BUNDLES.map((bundle) => bundle.id),
    },
    analytes: { type: [String], required: true },
    intervalMonths: { type: Number, required: true, enum: [...RETEST_INTERVALS] },
    enabled: { type: Boolean, default: true },
    lastSentFor: { type: String, default: null },
    lastSentAt: { type: Date, default: null },
    pendingSend: {
      type: {
        dueDay: { type: String, required: true },
        claimedAt: { type: Date, required: true },
        claimId: String,
      },
      default: null,
    },
    analyteState: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);

RetestReminderSchema.index({ userId: 1, profileId: 1, bundleId: 1 }, { unique: true });
RetestReminderSchema.index({ enabled: 1 });

export default mongoose.models.RetestReminder ??
  mongoose.model<IRetestReminder>("RetestReminder", RetestReminderSchema);
