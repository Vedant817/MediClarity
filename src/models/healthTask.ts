import mongoose, { Schema } from "mongoose";

/**
 * F10 derived health task. Rows are derived from existing records
 * (uncertain/critical lab rows, pending medicines, incomplete
 * reports, visit questions/follow-ups, unanchored reminders,
 * expiring shares) and reconciled on every derive pass: a task
 * whose source disappears is completed as source-resolved, while
 * the reader's own complete/snooze/dismiss decisions persist.
 * `safetyCritical` tasks (lab-marked critical rows) cannot be
 * dismissed — completing them is the only way to clear them.
 */
export const HEALTH_TASK_KINDS = [
  "uncertain_row",
  "critical_review",
  "unconfirmed_medicine",
  "incomplete_report",
  "visit_question",
  "visit_followup",
  "discharge_followup",
  "consultation_followup",
  "reminder_no_anchor",
  "expiring_share",
] as const;
export type HealthTaskKind = (typeof HEALTH_TASK_KINDS)[number];

export const HEALTH_TASK_STATUSES = ["open", "snoozed", "completed", "dismissed"] as const;
export type HealthTaskStatus = (typeof HEALTH_TASK_STATUSES)[number];

const HealthTaskSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    /**
     * F01: subject profile these tasks belong to. Null/absent = the
     * account holder's own ("self") subject — all legacy rows. One
     * account can hold task sets for several subjects, keyed apart
     * by (userId, profileId, dedupeKey).
     */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    /** Stable per source fact, e.g. `uncertain:<labId>` — derivation is idempotent. */
    dedupeKey: { type: String, required: true, maxlength: 200 },
    kind: { type: String, enum: [...HEALTH_TASK_KINDS], required: true },
    status: { type: String, enum: [...HEALTH_TASK_STATUSES], default: "open", index: true },
    safetyCritical: { type: Boolean, default: false },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    sourceType: { type: String, required: true, maxlength: 40 },
    sourceId: { type: String, required: true, maxlength: 64 },
    reportId: { type: Schema.Types.ObjectId, ref: "Report", default: null },
    labId: { type: Schema.Types.ObjectId, ref: "LabResult", default: null },
    /** Administrative due day (YYYY-MM-DD) when the source supplies one; never for safety items. */
    dueDay: { type: String, trim: true, maxlength: 10, default: null },
    snoozedUntilDay: { type: String, trim: true, maxlength: 10, default: null },
    resolution: { type: String, trim: true, maxlength: 60, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

HealthTaskSchema.index(
  { userId: 1, profileId: 1, dedupeKey: 1 },
  { unique: true, name: "userProfileDedupe" },
);
HealthTaskSchema.index({ userId: 1, status: 1, dueDay: 1 });

export type IHealthTask = InstanceType<typeof mongoose.Model>;
const HealthTask = mongoose.models.HealthTask || mongoose.model("HealthTask", HealthTaskSchema);

export default HealthTask;
