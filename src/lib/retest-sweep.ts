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
import Profile from "@/models/profile";
import RetestReminder from "@/models/retestReminder";
import type { EmailTransport } from "./email";
import { signUnsubscribe } from "./reminder-token";
import { consentWithdrawn } from "./consent";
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
  /** N03: consent rechecked immediately before dispatch (default: real consent store, fail-closed). */
  consentWithdrawn?: (userId: string) => Promise<boolean>;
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
  /** F01 subject profile (absent/null = account holder self). */
  profileId?: unknown;
  analytes: string[];
  intervalMonths: number;
  lastSentFor?: string | null;
  analyteState?: Record<
    string,
    { sentFor?: string; anchorOverride?: string; snoozedUntil?: string }
  > | null;
};

type DueAnalyte = { analyte: string; dueDay: string };

/**
 * The newest report date per (user, subject, analyte) in one read.
 * F01: subject key normalizes legacy self labs (profileId null) and
 * vault-era self labs (profileId = self profile) into one "self"
 * bucket, so a reminder's clock only ever runs from its own
 * subject's reports.
 */
async function newestReportByAnalyte(reminders: ReminderRow[]): Promise<Map<string, number>> {
  const userIds = [...new Set(reminders.map((reminder) => reminder.userId))];
  const analytes = [...new Set(reminders.flatMap((reminder) => reminder.analytes ?? []))];
  const result = new Map<string, number>();
  if (userIds.length === 0 || analytes.length === 0) return result;

  const selfProfiles = await Profile.find({
    ownerUserId: { $in: userIds },
    relation: "self",
  })
    .select("_id ownerUserId")
    .lean();
  const selfIdByUser = new Map(selfProfiles.map((p) => [p.ownerUserId, String(p._id)]));
  const subjectKey = (userId: string, profileId: unknown): string => {
    if (profileId == null) return "self";
    const pid = String(profileId);
    return pid === selfIdByUser.get(userId) ? "self" : pid;
  };

  const rows = await LabResult.aggregate<{
    _id: { userId: string; profileKey: unknown; canonicalName: string };
    newest: Date;
  }>([
    { $match: { userId: { $in: userIds }, canonicalName: { $in: analytes } } },
    {
      $group: {
        _id: {
          userId: "$userId",
          profileKey: { $ifNull: ["$profileId", "self"] },
          canonicalName: "$canonicalName",
        },
        newest: { $max: "$date" },
      },
    },
  ]);
  for (const row of rows) {
    const key = `${row._id.userId}::${subjectKey(row._id.userId, row._id.profileKey)}::${row._id.canonicalName}`;
    const ms = new Date(row.newest).valueOf();
    const existing = result.get(key);
    if (existing === undefined || ms > existing) result.set(key, ms);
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
    .select({
      userId: 1,
      profileId: 1,
      analytes: 1,
      intervalMonths: 1,
      lastSentFor: 1,
      analyteState: 1,
    })
    .lean<ReminderRow[]>();
  result.scanned = reminders.length;
  const newest = await newestReportByAnalyte(reminders);

  // N01: each analyte anchors on its OWN newest report (or the user's
  // manual-completion override). A Vitamin D report must never reset
  // the HbA1c clock — the old bundle-max anchor did exactly that.
  const candidates: Array<{ reminder: ReminderRow; dueAnalytes: DueAnalyte[] }> = [];
  for (const reminder of reminders) {
    const dueAnalytes: DueAnalyte[] = [];
    let anyAnchor = false;
    let anySettled = false;
    const subjectKey = reminder.profileId ? String(reminder.profileId) : "self";
    for (const analyte of reminder.analytes ?? []) {
      const newestMs = newest.get(`${reminder.userId}::${subjectKey}::${analyte}`);
      const state = reminder.analyteState?.[analyte] ?? {};
      const newestDay = newestMs != null ? istDay(new Date(newestMs)) : null;
      const anchorDay = [newestDay, state.anchorOverride].filter(Boolean).sort().at(-1) ?? null;
      if (!anchorDay) continue;
      anyAnchor = true;
      const dueDay = addMonthsClamped(anchorDay, reminder.intervalMonths);
      if (dueDay > today) continue;
      // Legacy bundle-level lastSentFor maps onto per-analyte sentFor
      // on read: anything due on/before it was already notified.
      const sentFor =
        state.sentFor ??
        (reminder.lastSentFor && dueDay <= reminder.lastSentFor ? dueDay : undefined);
      if (sentFor === dueDay) {
        anySettled = true;
        continue;
      }
      if (state.snoozedUntil && today < state.snoozedUntil) {
        anySettled = true;
        continue;
      }
      dueAnalytes.push({ analyte, dueDay });
    }
    if (!anyAnchor) {
      skip("no_report");
      continue;
    }
    if (dueAnalytes.length === 0) {
      skip(anySettled ? "already_sent" : "not_due");
      continue;
    }
    result.due += 1;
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
    candidates.push({ reminder, dueAnalytes });
  }
  if (candidates.length === 0) return result;
  // Every candidate already passed these checks; this narrows the types.
  if (!transport || !secret) return result;

  // One bulk claim; the per-reminder filter keeps the exactly-once guarantee,
  // and a unique claim id tells us which claims actually won.
  const claimId = randomUUID();
  const staleBefore = new Date(now.valueOf() - LEASE_MS);
  const claims = candidates.map(({ reminder, dueAnalytes }) => ({
    updateOne: {
      filter: {
        _id: reminder._id,
        enabled: true,
        $or: [{ pendingSend: null }, { "pendingSend.claimedAt": { $lt: staleBefore } }],
      },
      update: {
        $set: {
          pendingSend: {
            dueDay:
              dueAnalytes
                .map((a) => a.dueDay)
                .sort()
                .at(-1) ?? today,
            claimedAt: now,
            claimId,
          },
        },
      },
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

  const successes: Array<{ id: unknown; dueAnalytes: DueAnalyte[] }> = [];
  const failures: Array<unknown> = [];
  for (const { reminder, dueAnalytes } of candidates) {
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
    // N03: consent is rechecked immediately before dispatch
    // (fail-closed), after the DB claim but before any send.
    const withdrawn = deps.consentWithdrawn
      ? await deps.consentWithdrawn(reminder.userId)
      : await consentWithdrawn(reminder.userId, "ai_processing").catch(() => true);
    if (withdrawn) {
      failures.push(reminder._id);
      skip("consent_off");
      continue;
    }
    // B04: durable receipt before the send. If a previous sweep crashed
    // after sending but before finalizing, the completed receipt makes
    // this occurrence retire without a duplicate email.
    const dueKey = dueAnalytes
      .map((a) => `${a.analyte}@${a.dueDay}`)
      .sort()
      .join(",");
    const claim = await claimOperation({
      userId: reminder.userId,
      scope: "reminder-send",
      operationKey: `${id}:${dueKey}`,
      fingerprint: operationFingerprint({ email, due: dueAnalytes }),
      leaseMs: LEASE_MS,
    });
    if (claim.status === "completed") {
      successes.push({ id: reminder._id, dueAnalytes });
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
      const sentResult = await transport.send({
        to: email,
        ...content,
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      });
      await completeOperation(
        reminder.userId,
        claim.receiptId,
        (sentResult as { id?: string } | undefined)?.id,
      );
      successes.push({ id: reminder._id, dueAnalytes });
      result.sent += 1;
    } catch {
      await failOperation(reminder.userId, claim.receiptId);
      failures.push(reminder._id);
      result.failed += 1;
    }
  }

  // Finalize: successes retire each notified analyte (per-analyte
  // sentFor + legacy bundle lastSentFor), failures release the lease.
  for (const success of successes) {
    const doc = await RetestReminder.findById(success.id)
      .select({ analyteState: 1 })
      .lean<ReminderRow>();
    const analyteState: NonNullable<ReminderRow["analyteState"]> = {
      ...(doc?.analyteState ?? {}),
    };
    for (const due of success.dueAnalytes) {
      analyteState[due.analyte] = { ...analyteState[due.analyte], sentFor: due.dueDay };
    }
    await RetestReminder.updateOne(
      { _id: success.id },
      {
        $set: {
          analyteState,
          lastSentFor:
            success.dueAnalytes
              .map((a) => a.dueDay)
              .sort()
              .at(-1) ?? today,
          lastSentAt: now,
          pendingSend: null,
        },
      },
    );
  }
  if (failures.length > 0) {
    await RetestReminder.bulkWrite(
      failures.map((id) => ({
        updateOne: { filter: { _id: id }, update: { $set: { pendingSend: null } } },
      })),
      { ordered: false },
    );
  }

  return result;
}
