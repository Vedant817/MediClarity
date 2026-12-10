import mongoose, { Document, Schema } from "mongoose";

export const CREDIT_ENTRY_KINDS = ["grant", "consume", "refund", "expire"] as const;
export type CreditEntryKind = (typeof CREDIT_ENTRY_KINDS)[number];

export type CreditEntry = {
  amount: number;
  kind: CreditEntryKind;
  reason?: string;
  /**
   * Unique per logical operation (`stripe:<session>`, `consume:<report>`,
   * `refund:<consume key>`). The atomic update refuses a duplicate key, so a
   * retried webhook or a double click cannot grant or spend twice.
   */
  idempotencyKey: string;
  at: Date;
};

export interface ICreditLedger extends Document {
  userId: string;
  balance: number;
  entries: CreditEntry[];
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * One document per user: the balance and its append-only entries move in a
 * single atomic update. Entries are never edited or removed; corrections are
 * new entries. The array stays small (a few dozen entries per user), so it is
 * embedded rather than a second collection that would need a transaction.
 */
const CreditLedgerSchema = new Schema<ICreditLedger>(
  {
    userId: { type: String, required: true, unique: true, index: true },
    balance: { type: Number, required: true, default: 0, min: 0 },
    entries: {
      type: [
        new Schema<CreditEntry>(
          {
            amount: { type: Number, required: true },
            kind: { type: String, required: true, enum: CREDIT_ENTRY_KINDS },
            reason: String,
            idempotencyKey: { type: String, required: true },
            at: { type: Date, required: true, default: Date.now },
          },
          { _id: true },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

export default mongoose.models.CreditLedger ??
  mongoose.model<ICreditLedger>("CreditLedger", CreditLedgerSchema);
