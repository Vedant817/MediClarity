// P6 T6.8: report credits.
//
// Every operation is one atomic update on the user's ledger document: the
// balance change and the append-only entry move together, guarded by the
// balance (never below zero) and by a unique idempotency key (never twice).
// No transaction is needed, so it works on a standalone MongoDB.

import connectDB from "@/lib/db";
import CreditLedger, { type CreditEntry } from "@/models/creditLedger";

export type CreditResult = { balance: number; entry: CreditEntry } | null;

async function append(input: {
  userId: string;
  amount: number;
  kind: CreditEntry["kind"];
  idempotencyKey: string;
  reason?: string;
  requiresBalance?: boolean;
  /** The entry that must already exist (a refund needs its spend). */
  requiresEntry?: string;
}): Promise<CreditResult> {
  await connectDB();
  const entry: CreditEntry = {
    amount: input.amount,
    kind: input.kind,
    idempotencyKey: input.idempotencyKey,
    reason: input.reason,
    at: new Date(),
  };
  const filter: Record<string, unknown> = {
    userId: input.userId,
    $and: [
      { "entries.idempotencyKey": { $ne: input.idempotencyKey } },
      ...(input.requiresEntry ? [{ "entries.idempotencyKey": input.requiresEntry }] : []),
    ],
  };
  if (input.requiresBalance) filter.balance = { $gte: Math.abs(input.amount) };

  const update = { $inc: { balance: input.amount }, $push: { entries: entry } };
  let account: { balance: number } | null = null;
  try {
    account = await CreditLedger.findOneAndUpdate(filter, update, {
      new: true,
      upsert: !input.requiresBalance && !input.requiresEntry,
      setDefaultsOnInsert: true,
    }).lean<{ balance: number }>();
  } catch (error) {
    // A concurrent upsert created the document first; fall through to retry.
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  if (account) return { balance: account.balance, entry };

  // No match: either the key already ran (idempotent success) or the balance
  // was too low.
  const existing = await CreditLedger.findOne({
    userId: input.userId,
    "entries.idempotencyKey": input.idempotencyKey,
  }).lean<{ balance: number; entries: CreditEntry[] }>();
  if (existing) {
    return {
      balance: existing.balance,
      entry: existing.entries.find((item) => item.idempotencyKey === input.idempotencyKey)!,
    };
  }
  if (!input.requiresBalance && !input.requiresEntry) {
    // The document existed but the entry did not (an upsert race lost).
    const retried = await CreditLedger.findOneAndUpdate(
      { userId: input.userId, "entries.idempotencyKey": { $ne: input.idempotencyKey } },
      update,
      { new: true },
    ).lean<{ balance: number }>();
    if (retried) return { balance: retried.balance, entry };
  }
  return null;
}

/** Add credits (a purchase, a refund, an admin grant). Idempotent per key. */
export function grantCredits(input: {
  userId: string;
  amount: number;
  idempotencyKey: string;
  reason?: string;
  kind?: "grant" | "refund";
}): Promise<CreditResult> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new Error("Credit grants must be positive whole numbers");
  }
  return append({ ...input, kind: input.kind ?? "grant" });
}

/** Spend one credit atomically; null when the balance is zero. */
export function consumeCredit(input: {
  userId: string;
  idempotencyKey: string;
  reason?: string;
}): Promise<CreditResult> {
  return append({ ...input, amount: -1, kind: "consume", requiresBalance: true });
}

/** Give back a consumed credit (a failed ingest). Idempotent per key. */
export function refundCredit(input: {
  userId: string;
  consumeKey: string;
  reason?: string;
}): Promise<CreditResult> {
  return append({
    userId: input.userId,
    amount: 1,
    kind: "refund",
    idempotencyKey: `refund:${input.consumeKey}`,
    requiresEntry: input.consumeKey,
    reason: input.reason,
  });
}

export async function creditBalance(userId: string): Promise<number> {
  await connectDB();
  const account = await CreditLedger.findOne({ userId }).select({ balance: 1 }).lean<{
    balance?: number;
  }>();
  return account?.balance ?? 0;
}
