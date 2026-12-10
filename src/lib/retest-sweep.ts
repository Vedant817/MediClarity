// P6 T6.4: the daily retest reminder sweep.
//
// For every enabled reminder: find the newest report that covers one of its
// analytes, add the user's interval, and send at most one generic email per due
// day. Idempotency is a leased claim in the database, so two concurrent sweeps
// cannot double-send and a crashed send is retried after the lease expires.

import LabResult from "@/models/labResult";
import RetestReminder from "@/models/retestReminder";
import type { EmailTransport } from "./email";
import { signUnsubscribe } from "./reminder-token";
import { addMonthsClamped, istDay, sendWindow } from "./retest-schedule";
import { retestEmail } from "./retest-email";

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
    .lean();
  result.scanned = reminders.length;

  for (const reminder of reminders) {
    const newest = await LabResult.findOne({
      userId: reminder.userId,
      canonicalName: { $in: reminder.analytes },
    })
      .sort({ date: -1 })
      .select({ date: 1 })
      .lean();
    if (!newest?.date) {
      skip("no_report");
      continue;
    }
    const dueDay = addMonthsClamped(istDay(new Date(newest.date)), reminder.intervalMonths);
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

    const claimed = await RetestReminder.findOneAndUpdate(
      {
        _id: reminder._id,
        enabled: true,
        lastSentFor: { $ne: dueDay },
        $or: [
          { pendingSend: null },
          { "pendingSend.claimedAt": { $lt: new Date(now.valueOf() - LEASE_MS) } },
        ],
      },
      { $set: { pendingSend: { dueDay, claimedAt: now } } },
      { new: true },
    );
    if (!claimed) {
      skip("in_flight");
      continue;
    }

    const release = () =>
      RetestReminder.updateOne({ _id: reminder._id }, { $set: { pendingSend: null } });

    const email = await resolveEmail(reminder.userId);
    if (!email) {
      await release();
      skip("no_email");
      continue;
    }

    const unsubscribeUrl = `${appUrl}/api/reminders/unsubscribe?token=${encodeURIComponent(
      signUnsubscribe(String(reminder._id), secret),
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
      await RetestReminder.updateOne(
        { _id: reminder._id },
        { $set: { lastSentFor: dueDay, lastSentAt: now, pendingSend: null } },
      );
      result.sent += 1;
    } catch {
      await release();
      result.failed += 1;
    }
  }

  return result;
}
