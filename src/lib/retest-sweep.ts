// P6 T6.4: the daily retest reminder sweep.
//
// For every enabled reminder: find the newest report that covers one of its
// analytes, add the user's interval, and send at most one generic email per due
// day. Idempotency is a leased claim in the database, so two concurrent sweeps
// cannot double-send and a crashed send is retried after the lease expires.
//
// The reads and writes are batched: one aggregate for the newest report per
// (user, analyte), one bulk claim, one bulk finalize. Only the email sends stay
// per reminder (a provider call is inherently individual).

import { randomUUID } from "node:crypto";
import LabResult from "@/models/labResult";
import RetestReminder from "@/models/retestReminder";
import type { EmailTransport } from "./email";
import { signUnsubscribe } from "./reminder-token";
import { addMonthsClamped, istDay, sendWindow } from "./retest-schedule";
import { retestEmail } from "./retest-email";
import {
  claimOperation,
  completeOperation,
  failOperation,
  operationFingerprint,
} from "./operation-receipt";

const LEASE_MS = 60 * 60 * 1000;

export type SweepDeps = {
  now?: Date;
  /** Null when no email provider is configured; the sweep then sends nothing. */
  transport?: EmailTransport | null;
  /** The account email, resolved server-side (Clerk). */
  resolveEmail?: (userId: string) => Promise<string | null>;
  /** Signs unsubscribe links. Without it nothing is sent. */
  secret?: string | null;
  appUrl?: string;
};

export type SweepResult = {
  scanned: number;
  due: number;
  sent: number;
  failed: number;
  skipped: Record<string, number>;
};

type ReminderRow = {
  _id: unknown;
  userId: string;
  analytes: string[];
  intervalMonths: number;
  lastSentFor?: string | null;
};

/** The newest report date per (user, analyte) for every reminder in one read. */
async function newestReportByAnalyte(reminders: ReminderRow[]): Promise<Map<string, number>> {
  const userIds = [...new Set(reminders.map((reminder) => reminder.userId))];
  const analytes = [...new Set(reminders.flatMap((reminder) => reminder.analytes ?? []))];
  const result = new Map<string, number>();
  if (userIds.length === 0 || analytes.length === 0) return result;

  const rows = await LabResult.aggregate<{
    _id: { userId: string; canonicalName: string };
    newest: Date;
  }>([
    { $match: { userId: { $in: userIds }, canonicalName: { $in: analytes } } },
    {
      $group: {
        _id: { userId: "$userId", canonicalName: "$canonicalName" },
        newest: { $max: "$date" },
      },
    },
  ]);
  for (const row of rows) {
    result.set(`${row._id.userId}::${row._id.canonicalName}`, new Date(row.newest).valueOf());
  }
  return result;
}

export async function sweepRetestReminders(deps: SweepDeps = {}): Promise<SweepResult> {
  const now = deps.now ?? new Date();
  const transport = deps.transport ?? null;
  const secret = deps.secret ?? null;
  const resolveEmail = deps.resolveEmail ?? (async () => null);
  const appUrl = (deps.appUrl ?? "http://localhost:3000").replace(/\/$/, "");
  const today = istDay(now);
  const window = sendWindow(now);

  const result: SweepResult = { scanned: 0, due: 0, sent: 0, failed: 0, skipped: {} };
  const skip = (reason: string) => {
    result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
  };

  const reminders = await RetestReminder.find({ enabled: true })
    .select({ userId: 1, analytes: 1, intervalMonths: 1, lastSentFor: 1 })
    .lean<ReminderRow[]>();
  result.scanned = reminders.length;
  const newest = await newestReportByAnalyte(reminders);

  const candidates: Array<{ reminder: ReminderRow; dueDay: string }> = [];
  for (const reminder of reminders) {
    const newestMs = Math.max(
      ...(reminder.analytes ?? [])
        .map((analyte) => newest.get(`${reminder.userId}::${analyte}`))
        .filter((value): value is number => value != null),
    );
    if (!Number.isFinite(newestMs)) {
      skip("no_report");
      continue;
    }
    const dueDay = addMonthsClamped(istDay(new Date(newestMs)), reminder.intervalMonths);
    if (dueDay > today) {
      skip("not_due");
      continue;
    }
    result.due += 1;
    if (reminder.lastSentFor === dueDay) {
      skip("already_sent");
      continue;
    }
    if (!window.allowed) {
      skip("quiet_hours");
      continue;
    }
    if (!transport) {
      skip("no_transport");
      continue;
    }
    if (!secret) {
      // Never send an email whose unsubscribe link would not work.
      skip("no_secret");
      continue;
    }
    candidates.push({ reminder, dueDay });
  }
  if (candidates.length === 0) return result;
  // Every candidate already passed these checks; this narrows the types.
  if (!transport || !secret) return result;

  // One bulk claim; the per-reminder filter keeps the exactly-once guarantee,
  // and a unique claim id tells us which claims actually won.
  const claimId = randomUUID();
  const staleBefore = new Date(now.valueOf() - LEASE_MS);
  const claims = candidates.map(({ reminder, dueDay }) => ({
    updateOne: {
      filter: {
        _id: reminder._id,
        enabled: true,
        lastSentFor: { $ne: dueDay },
        $or: [{ pendingSend: null }, { "pendingSend.claimedAt": { $lt: staleBefore } }],
      },
      update: { $set: { pendingSend: { dueDay, claimedAt: now, claimId } } },
    },
  }));
  await RetestReminder.bulkWrite(claims, { ordered: false });
  const claimedIds = new Set(
    (
      await RetestReminder.find({
        _id: { $in: candidates.map(({ reminder }) => reminder._id) },
        "pendingSend.claimId": claimId,
      })
        .select({ _id: 1 })
        .lean<Array<{ _id: unknown }>>()
    ).map((row) => String(row._id)),
  );

  const successes: Array<{ id: unknown; dueDay: string }> = [];
  const failures: Array<unknown> = [];
  for (const { reminder, dueDay } of candidates) {
    const id = String(reminder._id);
    if (!claimedIds.has(id)) {
      skip("in_flight");
      continue;
    }
    const email = await resolveEmail(reminder.userId);
    if (!email) {
      failures.push(reminder._id);
      skip("no_email");
      continue;
    }
    // B04: durable receipt before the send. If a previous sweep crashed
    // after sending but before finalizing, the completed receipt makes
    // this occurrence retire without a duplicate email.
    const claim = await claimOperation({
      userId: reminder.userId,
      scope: "reminder-send",
      operationKey: `${id}:${dueDay}`,
      fingerprint: operationFingerprint({ email, dueDay }),
      leaseMs: LEASE_MS,
    });
    if (claim.status === "completed") {
      successes.push({ id: reminder._id, dueDay });
      skip("already_dispatched");
      continue;
    }
    if (claim.status !== "claimed") {
      failures.push(reminder._id);
      skip(claim.status === "conflict" ? "receipt_conflict" : "in_flight");
      continue;
    }
    const unsubscribeUrl = `${appUrl}/api/reminders/unsubscribe?token=${encodeURIComponent(
      signUnsubscribe(id, secret),
    )}`;
    const content = retestEmail({ appUrl, unsubscribeUrl });
    try {
      await transport.send({
        to: email,
        ...content,
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      });
      await completeOperation(reminder.userId, claim.receiptId);
      successes.push({ id: reminder._id, dueDay });
      result.sent += 1;
    } catch {
      await failOperation(reminder.userId, claim.receiptId);
      failures.push(reminder._id);
      result.failed += 1;
    }
  }

  // One bulk finalize: successes retire the due day, failures release the lease.
  const finalize = [
    ...successes.map(({ id, dueDay }) => ({
      updateOne: {
        filter: { _id: id },
        update: { $set: { lastSentFor: dueDay, lastSentAt: now, pendingSend: null } },
      },
    })),
    ...failures.map((id) => ({
      updateOne: { filter: { _id: id }, update: { $set: { pendingSend: null } } },
    })),
  ];
  if (finalize.length > 0) await RetestReminder.bulkWrite(finalize, { ordered: false });

  return result;
}
