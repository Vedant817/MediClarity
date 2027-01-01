/**
 * F10 health tasks (Stage 3, reliability plan §6): derived,
 * deduplicated action items with stable keys. Derivation runs on
 * read and is idempotent — repeating it never duplicates a task,
 * the reader's complete/snooze/dismiss decisions persist, and a
 * task whose source fact disappears (result confirmed, medicine
 * confirmed, question discussed, report deleted) resolves itself
 * instead of haunting the list. Safety items (lab-marked critical
 * rows) can be completed but never dismissed.
 */
import HealthTask from "@/models/healthTask";
import LabResult from "@/models/labResult";
import Medication from "@/models/medication";
import MedicalDocument from "@/models/medicalDocument";
import Report from "@/models/report";
import RetestReminder from "@/models/retestReminder";
import VaultShare from "@/models/vaultShare";
import VisitPreparation from "@/models/visitPreparation";
import { calendarDay } from "./report-date.ts";
import { profileMatchesSubject, subjectMongoFilter, type ResolvedSubject } from "./subject.ts";

export const REVIEW_KINDS = [
  "uncertain_row",
  "critical_review",
  "unconfirmed_medicine",
  "incomplete_report",
  "reminder_no_anchor",
] as const;

export type TaskCandidate = {
  dedupeKey: string;
  kind: string;
  title: string;
  reason: string;
  sourceType: string;
  sourceId: string;
  reportId?: string | null;
  labId?: string | null;
  dueDay?: string | null;
  safetyCritical?: boolean;
};

export type HealthTaskDoc = {
  _id: unknown;
  userId: string;
  profileId?: unknown;
  dedupeKey: string;
  kind: string;
  status: string;
  safetyCritical?: boolean;
  title: string;
  reason: string;
  sourceType: string;
  sourceId: string;
  reportId?: unknown;
  labId?: unknown;
  dueDay?: string | null;
  snoozedUntilDay?: string | null;
  resolution?: string | null;
  completedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
};

export function serializeHealthTask(task: HealthTaskDoc) {
  return {
    id: String(task._id),
    dedupeKey: task.dedupeKey,
    profileId: task.profileId ? String(task.profileId) : null,
    kind: task.kind,
    status: task.status,
    safetyCritical: task.safetyCritical === true,
    title: task.title,
    reason: task.reason,
    sourceType: task.sourceType,
    sourceId: task.sourceId,
    reportId: task.reportId ? String(task.reportId) : null,
    labId: task.labId ? String(task.labId) : null,
    dueDay: task.dueDay ?? null,
    snoozedUntilDay: task.snoozedUntilDay ?? null,
    resolution: task.resolution ?? null,
    completedAt: task.completedAt ? new Date(task.completedAt).toISOString() : null,
    createdAt: task.createdAt ? new Date(task.createdAt).toISOString() : null,
    updatedAt: task.updatedAt ? new Date(task.updatedAt).toISOString() : null,
  };
}

function validDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return calendarDay(value) === value ? value : null;
}

async function capped<T>(
  label: string,
  cap: number,
  truncated: Set<string>,
  run: (limit: number) => Promise<T[]>,
): Promise<T[]> {
  const rows = await run(cap + 1);
  if (rows.length > cap) truncated.add(label);
  return rows.slice(0, cap);
}

/**
 * Collect every currently-actionable source fact for this user.
 * F01: `userId` is the DATA owner; when a vault subject is given,
 * sources are restricted to that subject (labs/reports/drafts by
 * their profileId; shares via their report's subject). Kinds with
 * no subject binding yet (medications, reminders) yield no
 * candidates for non-self subjects and are reported excluded.
 */
export async function collectTaskCandidates(
  userId: string,
  now: Date,
  subject?: ResolvedSubject,
): Promise<{
  candidates: TaskCandidate[];
  truncatedKinds: string[];
  excludedKinds: string[];
}> {
  const truncated = new Set<string>();
  const excludedKinds: string[] = [];
  const candidates: TaskCandidate[] = [];
  const scoped = subject?.vaultEnabled === true;
  const subjFilter = subject ? subjectMongoFilter(subject) : {};
  const labFilter = (extra: Record<string, unknown>) =>
    scoped ? { $and: [{ userId, ...extra }, subjFilter] } : { userId, ...extra };

  // Lab-row tasks (uncertain grounding + lab-marked critical).
  const [uncertainLabs, criticalLabs] = await Promise.all([
    capped("uncertain_row", 1000, truncated, (lim) =>
      LabResult.find(labFilter({ valueGrounded: false }))
        .select("_id reportId canonicalName test")
        .sort({ date: -1, _id: -1 })
        .limit(lim)
        .lean(),
    ),
    capped("critical_review", 1000, truncated, (lim) =>
      LabResult.find(labFilter({ labMarkedCritical: true }))
        .select("_id reportId canonicalName test")
        .sort({ date: -1, _id: -1 })
        .limit(lim)
        .lean(),
    ),
  ]);

  // Fenced (being-deleted) reports contribute no tasks.
  const labReportIds = [
    ...new Set([...uncertainLabs, ...criticalLabs].map((l) => String(l.reportId))),
  ];
  const fencedReportIds = new Set(
    labReportIds.length
      ? (
          await Report.find({ _id: { $in: labReportIds }, deletedAt: { $ne: null } })
            .select("_id")
            .lean()
        ).map((r) => String(r._id))
      : [],
  );
  // Hoisted above the prefetch: the collects below close over these.
  const incompleteFilter = {
    userId,
    deletedAt: null,
    "ingestStages.extractionOutcome": { $in: ["partial", "no-results"] },
  };
  const weekOut = new Date(now.getTime() + 7 * 86_400_000);
  // Independent collects run concurrently (F-SU-182 perf): fetch
  // timing changes only — candidate push order below is unchanged.
  const [
    pendingMeds,
    incompleteReports,
    drafts,
    reminders,
    dischargeDocs,
    consultationDocs,
    expiringShares,
  ] = await Promise.all([
    capped("unconfirmed_medicine", 1000, truncated, (lim) =>
      Medication.find(
        scoped
          ? { $and: [{ userId, status: "pending" }, subjFilter] }
          : { userId, status: "pending" },
      )
        .select("_id name printedText")
        .sort({ createdAt: -1 })
        .limit(lim)
        .lean(),
    ),
    capped("incomplete_report", 500, truncated, (lim) =>
      Report.find(scoped ? { $and: [incompleteFilter, subjFilter] } : incompleteFilter)
        .select("_id ingestStages.extractionOutcome")
        .sort({ createdAt: -1 })
        .limit(lim)
        .lean(),
    ),
    capped("visit_question", 200, truncated, (lim) =>
      VisitPreparation.find(
        scoped ? { $and: [{ userId, status: "draft" }, subjFilter] } : { userId, status: "draft" },
      )
        .select("_id questions visitDate followUp")
        .sort({ updatedAt: -1 })
        .limit(lim)
        .lean(),
    ),
    capped("reminder_no_anchor", 500, truncated, (lim) =>
      RetestReminder.find(
        scoped ? { $and: [{ userId, enabled: true }, subjFilter] } : { userId, enabled: true },
      )
        .select("_id analytes analyteState")
        .sort({ updatedAt: -1 })
        .limit(lim)
        .lean(),
    ),
    capped("discharge_followup", 200, truncated, (lim) =>
      MedicalDocument.find(
        scoped
          ? {
              $and: [
                { userId, documentType: "discharge_summary", "discharge.captureState": "reviewed" },
                subjFilter,
              ],
            }
          : { userId, documentType: "discharge_summary", "discharge.captureState": "reviewed" },
      )
        .select("_id discharge.followUps")
        .sort({ reviewedAt: -1 })
        .limit(lim)
        .lean(),
    ),
    capped("consultation_followup", 200, truncated, (lim) =>
      MedicalDocument.find(
        scoped
          ? {
              $and: [
                {
                  userId,
                  documentType: "consultation_note",
                  "consultation.captureState": "reviewed",
                },
                subjFilter,
              ],
            }
          : { userId, documentType: "consultation_note", "consultation.captureState": "reviewed" },
      )
        .select("_id consultation.followUps")
        .sort({ reviewedAt: -1 })
        .limit(lim)
        .lean(),
    ),
    capped("expiring_share", 500, truncated, (lim) =>
      VaultShare.find({
        ownerId: userId,
        revokedAt: null,
        expiresAt: { $gt: now, $lte: weekOut },
      })
        .select("_id reportId expiresAt")
        .sort({ expiresAt: 1 })
        .limit(lim)
        .lean(),
    ),
  ]);

  for (const lab of uncertainLabs) {
    if (fencedReportIds.has(String(lab.reportId))) continue;
    const name = lab.canonicalName || lab.test || "lab";
    candidates.push({
      dedupeKey: `uncertain:${lab._id}`,
      kind: "uncertain_row",
      title: `Review your ${name} result`,
      reason:
        "This result could not be matched confidently to its printed line, so it needs your check against the report.",
      sourceType: "lab",
      sourceId: String(lab._id),
      reportId: String(lab.reportId),
      labId: String(lab._id),
      dueDay: null,
    });
  }
  for (const lab of criticalLabs) {
    if (fencedReportIds.has(String(lab.reportId))) continue;
    const name = lab.canonicalName || lab.test || "lab";
    candidates.push({
      dedupeKey: `critical:${lab._id}`,
      kind: "critical_review",
      title: `Check your ${name} result promptly`,
      reason:
        "Your lab marked this result critical. Open the report and contact your doctor promptly; if you have severe symptoms, use emergency services (112 in India). This safety item cannot be dismissed — complete it after you have reviewed it.",
      sourceType: "lab",
      sourceId: String(lab._id),
      reportId: String(lab.reportId),
      labId: String(lab._id),
      dueDay: null,
      safetyCritical: true,
    });
  }

  // Unconfirmed extracted medicines (M01 pending mentions), profileId-scoped.
  // pendingMeds: collected in the parallel prefetch above.
  for (const med of pendingMeds) {
    const name = med.printedText || med.name;
    candidates.push({
      dedupeKey: `med-pending:${med._id}`,
      kind: "unconfirmed_medicine",
      title: `Confirm ${name}`,
      reason:
        "This medicine was read from a report and is not counted as yours until you confirm whether it is current.",
      sourceType: "medication",
      sourceId: String(med._id),
      dueDay: null,
    });
  }

  // Reports that saved incompletely.
  // incompleteReports: collected in the parallel prefetch above.
  for (const report of incompleteReports) {
    const outcome = report.ingestStages?.extractionOutcome;
    candidates.push({
      dedupeKey: `incomplete-report:${report._id}`,
      kind: "incomplete_report",
      title:
        outcome === "no-results"
          ? "A report saved with no structured results"
          : "A report was only partly readable",
      reason:
        outcome === "no-results"
          ? "No lab rows were structured from this report. Open the original to review it."
          : "Some rows could not be read cleanly. Open the report to check what is missing.",
      sourceType: "report",
      sourceId: String(report._id),
      reportId: String(report._id),
      dueDay: null,
    });
  }

  // Visit questions not yet discussed + approved follow-ups (F03).
  // drafts: collected in the parallel prefetch above.
  for (const draft of drafts) {
    for (const question of draft.questions ?? []) {
      if (question.discussed) continue;
      candidates.push({
        dedupeKey: `visit-question:${draft._id}:${question.id}`,
        kind: "visit_question",
        title: question.text,
        reason: "A question you saved for your visit that is not marked discussed yet.",
        sourceType: "visitPreparation",
        sourceId: String(draft._id),
        dueDay: validDay(draft.visitDate),
      });
    }
    if (draft.followUp?.approved === true) {
      const day = validDay(draft.followUp.day);
      if (day) {
        candidates.push({
          dedupeKey: `visit-followup:${draft._id}`,
          kind: "visit_followup",
          title: draft.followUp.text?.trim() || "Follow up from your visit",
          reason: "A follow-up you approved while preparing for a visit.",
          sourceType: "visitPreparation",
          sourceId: String(draft._id),
          dueDay: day,
        });
      }
    }
  }

  // Enabled reminders with no anchor can never fire (profileId-scoped).
  // reminders: collected in the parallel prefetch above.
  if (reminders.length > 0) {
    const allAnalytes = [...new Set(reminders.flatMap((r) => r.analytes ?? []))];
    const anchoredAnalytes = new Set(
      allAnalytes.length
        ? await LabResult.distinct(
            "canonicalName",
            scoped
              ? { $and: [{ userId, canonicalName: { $in: allAnalytes } }, subjFilter] }
              : { userId, canonicalName: { $in: allAnalytes } },
          )
        : [],
    );
    for (const reminder of reminders) {
      const state = (reminder.analyteState ?? {}) as Record<
        string,
        { anchorOverride?: string } | undefined
      >;
      for (const analyte of reminder.analytes ?? []) {
        if (anchoredAnalytes.has(analyte)) continue;
        if (validDay(state[analyte]?.anchorOverride)) continue;
        candidates.push({
          dedupeKey: `reminder-no-anchor:${reminder._id}:${analyte}`,
          kind: "reminder_no_anchor",
          title: `Reminder for ${analyte} needs a starting report`,
          reason:
            "This retest reminder has no report or manual date to count from, so it cannot fire yet.",
          sourceType: "reminder",
          sourceId: String(reminder._id),
          dueDay: null,
        });
      }
    }
  }

  // F08: owner-approved discharge follow-ups with an entered day.
  // Unreviewed captures and unapproved follow-ups never become tasks;
  // the printed text is carried verbatim as the task title.
  // dischargeDocs: collected in the parallel prefetch above.
  for (const doc of dischargeDocs) {
    const followUps = (doc.discharge?.followUps ?? []) as Array<{
      printedText: string;
      proposedDay?: string | null;
      approved?: boolean;
    }>;
    followUps.forEach((followUp, index) => {
      if (followUp.approved !== true) return;
      const day = validDay(followUp.proposedDay);
      if (!day) return;
      candidates.push({
        dedupeKey: `discharge-followup:${doc._id}:${index}`,
        kind: "discharge_followup",
        title: followUp.printedText,
        reason: "A follow-up from your discharge summary that you approved.",
        sourceType: "medicalDocument",
        sourceId: String(doc._id),
        dueDay: day,
      });
    });
  }

  // F08: owner-approved consultation follow-ups with an entered day.
  // Clinician text itself never becomes a task; only the manually
  // selected follow-up actions do.
  // consultationDocs: collected in the parallel prefetch above.
  for (const doc of consultationDocs) {
    const followUps = (doc.consultation?.followUps ?? []) as Array<{
      printedText: string;
      proposedDay?: string | null;
      approved?: boolean;
    }>;
    followUps.forEach((followUp, index) => {
      if (followUp.approved !== true) return;
      const day = validDay(followUp.proposedDay);
      if (!day) return;
      candidates.push({
        dedupeKey: `consultation-followup:${doc._id}:${index}`,
        kind: "consultation_followup",
        title: followUp.printedText,
        reason: "A follow-up from your consultation note that you approved.",
        sourceType: "medicalDocument",
        sourceId: String(doc._id),
        dueDay: day,
      });
    });
  }

  // Shares expiring within 7 days (ids only — never token material).
  // expiringShares: collected in the parallel prefetch above.
  // F01: shares inherit their report's subject.
  const visibleShares =
    scoped && subject
      ? await (async () => {
          const shareReportIds = [...new Set(expiringShares.map((s) => String(s.reportId)))];
          const reports = shareReportIds.length
            ? await Report.find({ _id: { $in: shareReportIds }, userId })
                .select("_id profileId")
                .lean()
            : [];
          const byId = new Map(reports.map((r) => [String(r._id), r]));
          return expiringShares.filter((s) =>
            profileMatchesSubject(byId.get(String(s.reportId))?.profileId ?? null, subject),
          );
        })()
      : expiringShares;
  for (const share of visibleShares) {
    candidates.push({
      dedupeKey: `share-expiring:${share._id}`,
      kind: "expiring_share",
      title: "A report share expires soon",
      reason:
        "Someone you shared a report with will lose access when this share expires. Review the share if that is not intended.",
      sourceType: "share",
      sourceId: String(share._id),
      reportId: String(share.reportId),
      dueDay: calendarDay(share.expiresAt) || null,
    });
  }

  return { candidates, truncatedKinds: [...truncated], excludedKinds };
}

/**
 * Reconcile derived candidates into stored tasks. Idempotent:
 * new candidates open, present candidates refresh their wording,
 * vanished sources resolve (unless that fetch was truncated, in
 * which case reconciliation for that kind is skipped entirely),
 * and expired snoozes reopen.
 */
export async function deriveHealthTasks(
  userId: string,
  now: Date = new Date(),
  subject?: ResolvedSubject,
): Promise<{
  truncatedKinds: string[];
  excludedKinds: string[];
  candidateCount: number;
}> {
  // F01: tasks are stored under the DATA owner, keyed apart by
  // subject (self always storage-null, matching legacy rows).
  const dataOwnerId = subject?.subjectOwnerUserId ?? userId;
  const storageProfileId =
    subject?.vaultEnabled === true && !subject.isSelf ? subject.subjectProfileId : null;
  const { candidates, truncatedKinds, excludedKinds } = await collectTaskCandidates(
    dataOwnerId,
    now,
    subject,
  );
  const truncatedKindSet = new Set(truncatedKinds);
  const candidateByKey = new Map(candidates.map((c) => [c.dedupeKey, c]));
  const today = calendarDay(now);

  const existing = await HealthTask.find({
    userId: dataOwnerId,
    profileId: storageProfileId,
  }).lean();
  const existingByKey = new Map(existing.map((t) => [t.dedupeKey, t]));

  for (const candidate of candidates) {
    const current = existingByKey.get(candidate.dedupeKey);
    if (!current) {
      await HealthTask.create({
        userId: dataOwnerId,
        profileId: storageProfileId,
        dedupeKey: candidate.dedupeKey,
        kind: candidate.kind,
        status: "open",
        safetyCritical: candidate.safetyCritical === true,
        title: candidate.title,
        reason: candidate.reason,
        sourceType: candidate.sourceType,
        sourceId: candidate.sourceId,
        reportId: candidate.reportId ?? null,
        labId: candidate.labId ?? null,
        dueDay: candidate.dueDay ?? null,
      });
      continue;
    }
    if (current.status === "open") {
      const patch: Record<string, unknown> = {};
      if (current.title !== candidate.title) patch.title = candidate.title;
      if (current.reason !== candidate.reason) patch.reason = candidate.reason;
      if ((current.dueDay ?? null) !== (candidate.dueDay ?? null))
        patch.dueDay = candidate.dueDay ?? null;
      if ((current.reportId ? String(current.reportId) : null) !== (candidate.reportId ?? null))
        patch.reportId = candidate.reportId ?? null;
      if ((current.labId ? String(current.labId) : null) !== (candidate.labId ?? null))
        patch.labId = candidate.labId ?? null;
      if (Object.keys(patch).length) {
        await HealthTask.updateOne({ _id: current._id }, { $set: patch });
      }
    } else if (
      current.status === "snoozed" &&
      current.snoozedUntilDay &&
      current.snoozedUntilDay < today
    ) {
      await HealthTask.updateOne(
        { _id: current._id },
        { $set: { status: "open", snoozedUntilDay: null } },
      );
    }
    // completed/dismissed/snoozed (not expired): the reader's decision stands.
  }

  // Source-resolved reconciliation for vanished candidates.
  for (const task of existing) {
    if (task.status !== "open" && task.status !== "snoozed") continue;
    if (candidateByKey.has(task.dedupeKey)) continue;
    if (truncatedKindSet.has(task.kind)) continue;
    await HealthTask.updateOne(
      { _id: task._id },
      {
        $set: {
          status: "completed",
          resolution: "source-resolved",
          completedAt: now,
          snoozedUntilDay: null,
        },
      },
    );
  }

  return { truncatedKinds, excludedKinds, candidateCount: candidates.length };
}

export type TaskBucket =
  "today" | "upcoming" | "needs-review" | "snoozed" | "completed" | "dismissed" | "all";

export function taskInBucket(task: HealthTaskDoc, bucket: TaskBucket, today: string): boolean {
  if (bucket === "all") return true;
  if (bucket === "completed") return task.status === "completed";
  if (bucket === "dismissed") return task.status === "dismissed";
  if (bucket === "snoozed") return task.status === "snoozed";
  if (task.status !== "open") return false;
  if (bucket === "needs-review") return (REVIEW_KINDS as readonly string[]).includes(task.kind);
  if (bucket === "today")
    return task.dueDay !== null && task.dueDay !== undefined && task.dueDay <= today;
  if (bucket === "upcoming")
    return task.dueDay !== null && task.dueDay !== undefined && task.dueDay > today;
  return true;
}

export function bucketCounts(tasks: HealthTaskDoc[], today: string) {
  const buckets: TaskBucket[] = [
    "today",
    "upcoming",
    "needs-review",
    "snoozed",
    "completed",
    "dismissed",
  ];
  const counts: Record<string, number> = { open: 0 };
  for (const task of tasks) {
    if (task.status === "open") counts.open += 1;
    for (const bucket of buckets) {
      if (taskInBucket(task, bucket, today)) counts[bucket] = (counts[bucket] ?? 0) + 1;
    }
  }
  for (const bucket of buckets) counts[bucket] ??= 0;
  return counts;
}

/** Due-day ascending (undated last), then newest first — stable and honest. */
export function sortTasks(tasks: HealthTaskDoc[]): HealthTaskDoc[] {
  return [...tasks].sort((a, b) => {
    const aDue = a.dueDay ?? null;
    const bDue = b.dueDay ?? null;
    if (aDue && bDue && aDue !== bDue) return aDue < bDue ? -1 : 1;
    if (aDue && !bDue) return -1;
    if (!aDue && bDue) return 1;
    const aCreated = a.createdAt ? a.createdAt.getTime() : 0;
    const bCreated = b.createdAt ? b.createdAt.getTime() : 0;
    if (aCreated !== bCreated) return bCreated - aCreated;
    return String(b._id).localeCompare(String(a._id));
  });
}
