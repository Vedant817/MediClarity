import mongoose, { Schema } from "mongoose";

/** In-app feedback/bug reports (Goal 7/7). Messages are user-typed free
 * text: they may contain anything the user chooses to write, so the
 * admin console treats them as support content, not clinical record. */
export const FEEDBACK_CATEGORIES = ["bug", "feedback", "other"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export interface IFeedbackReport {
  userId: string;
  category: FeedbackCategory;
  message: string;
  page?: string;
  createdAt: Date;
}

const FeedbackReportSchema = new Schema<IFeedbackReport>(
  {
    userId: { type: String, required: true, index: true },
    category: { type: String, enum: FEEDBACK_CATEGORIES, required: true },
    message: { type: String, required: true, maxlength: 2000 },
    page: { type: String, maxlength: 200 },
  },
  { timestamps: true },
);

export default mongoose.models.FeedbackReport ||
  mongoose.model<IFeedbackReport>("FeedbackReport", FeedbackReportSchema);
