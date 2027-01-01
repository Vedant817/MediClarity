import mongoose, { Schema, Document } from "mongoose";

export interface IMessage {
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: Date;
  /** Client-generated turn id (web pending-send recovery dedupe); user turns only. */
  clientId?: string;
  /** AI01: protected source references persisted with the reply for re-verification on restore. */
  sources?: unknown;
  evidence?: unknown;
  coverage?: unknown;
}

export interface IConversation extends Document {
  userId: string;
  /** F01 subject profile; absent/null = account holder self. */
  profileId?: import("mongoose").Types.ObjectId | null;
  /** F01 quarantine: legacy thread whose subject cannot be proven. */
  subjectQuarantined?: boolean;
  kind?: "report-chat" | "records-chat" | "appointment";
  sessionId?: string;
  context?: {
    summary?: string;
    ocr?: string;
  };
  messages: IMessage[];
  consumedProposal?: {
    kind: "booking" | "reschedule";
    providerId: string;
    date: string;
    time: string;
    summary: string;
    consumedAt: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const MessageSchema = new Schema<IMessage>({
  role: {
    type: String,
    required: true,
    enum: ["user", "assistant", "system"],
  },
  content: {
    type: String,
    required: true,
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
  clientId: {
    type: String,
    maxlength: 64,
  },
  sources: { type: Schema.Types.Mixed },
  evidence: { type: Schema.Types.Mixed },
  coverage: { type: Schema.Types.Mixed },
});

const ConversationSchema = new Schema<IConversation>({
  userId: {
    type: String,
    required: true,
    index: true,
  },
  /**
   * F01: subject profile this thread is about (null/absent = the
   * account holder's self). A thread bound to one subject can never
   * be resumed under another.
   */
  profileId: {
    type: Schema.Types.ObjectId,
    ref: "Profile",
    default: null,
    index: true,
  },
  subjectQuarantined: {
    type: Boolean,
    default: false,
    index: true,
  },
  kind: {
    type: String,
    enum: ["report-chat", "records-chat", "appointment"],
  },
  sessionId: {
    type: String,
  },
  context: {
    summary: { type: String },
    ocr: { type: String },
  },
  messages: [MessageSchema],
  consumedProposal: { type: Schema.Types.Mixed },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

// Index for efficient querying by userId and createdAt
ConversationSchema.index({ userId: 1, createdAt: -1 });
ConversationSchema.index(
  { userId: 1, kind: 1, sessionId: 1 },
  {
    unique: true,
    partialFilterExpression: { sessionId: { $type: "string" } },
  },
);

// Update the updatedAt timestamp before saving
ConversationSchema.pre<IConversation>("save", async function () {
  this.updatedAt = new Date(Date.now());
});

export default mongoose.models.Conversation ||
  mongoose.model<IConversation>("Conversation", ConversationSchema);
