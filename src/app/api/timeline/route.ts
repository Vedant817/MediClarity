import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { calendarDay } from "@/lib/report-date";
import {
  decodeTimelineCursor,
  paginateTimeline,
  sortTimelineEvents,
  TIMELINE_KINDS,
  type TimelineEvent,
  type TimelineKind,
} from "@/lib/timeline";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/**
 * F05 health timeline feed. Events are projected live from the
 * owning collections (reports, corrections, appointments, visit
 * notes, medicines, reminders) — no second copy of medical content.
 * Fetch caps per source are disclosed in coverage.truncatedSources
 * rather than silently dropping older history. Filters: `type`
 * (comma list of kinds), `from`/`to` (effective-day range), `limit`,
 * and the keyset `cursor` from a previous page.
 */
export async function GET(request: Request) {
  if (!isFeatureEnabled("healthTimeline")) return featureDisabledResponse("healthTimeline");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const requestedLimit = Number(params.get("limit") ?? 50);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 100)
    : 50;
  const typeParam = params.get("type")?.trim() ?? "";
  const kindFilter = new Set<string>();
  if (typeParam) {
    for (const raw of typeParam.split(",")) {
      const kind = raw.trim();
      if (!(TIMELINE_KINDS as readonly string[]).includes(kind)) {
        return NextResponse.json({ error: `Unknown timeline type: ${kind}` }, { status: 400 });
      }
      kindFilter.add(kind);
    }
  }
  const from = params.get("from")?.trim() ?? "";
  const to = params.get("to")?.trim() ?? "";
  if ((from && calendarDay(from) !== from) || (to && calendarDay(to) !== to)) {
    return NextResponse.json({ error: "Invalid date filter" }, { status: 400 });
  }
  const rawCursor = params.get("cursor");
  const cursor = rawCursor ? decodeTimelineCursor(rawCursor) : null;
  if (rawCursor && !cursor) {
    return NextResponse.json(
      { error: "Invalid pagination cursor — restart from the first page.", code: "INVALID_CURSOR" },
      { status: 400 },
    );
  }

  await connectDB();
  // F01 subject scope: server-resolved, deny-by-default. Kinds with
  // no subject binding yet (appointments, medications, reminders —
  // keyed to the account holder) are excluded for non-self subjects
  // and disclosed in coverage.subjectExcludedKinds, never guessed.
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, params.get("profile"));
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const dataOwnerId = subject.subjectOwnerUserId;
  const subjFilter = subjectMongoFilter(subject);
  const scoped = Object.keys(subjFilter).length > 0;
  const includeAccountKinds = !subject.vaultEnabled || subject.isSelf;
  const subjectExcludedKinds: string[] = includeAccountKinds
    ? []
    : ["appointment", "medication", "reminder_completed"];
  const repos = tenantRepos(dataOwnerId);
  const truncatedSources: string[] = [];
  const cappedFetch = async <T>(
    label: string,
    cap: number,
    run: (limit: number) => Promise<T[]>,
  ): Promise<T[]> => {
    const rows = await run(cap + 1);
    if (rows.length > cap) truncatedSources.push(label);
    return rows.slice(0, cap);
  };

  const events: TimelineEvent[] = [];

  // Reports: effective = printed/collected day, recorded = upload instant.
  const reports = await cappedFetch("reports", 1000, (lim) =>
    repos.reports
      .find(
        scoped
          ? { $and: [{ userId: dataOwnerId, deletedAt: null }, subjFilter] }
          : { userId: dataOwnerId, deletedAt: null },
      )
      .select("reportDate createdAt sourceLab profileId")
      .sort({ createdAt: -1 })
      .limit(lim)
      .lean(),
  );
  const reportIds = reports.map((r) => r._id);
  const [labCounts, correctionCounts] = reportIds.length
    ? await Promise.all([
        repos.labs.aggregate<{ _id: unknown; count: number }>([
          { $match: { userId: dataOwnerId, reportId: { $in: reportIds } } },
          { $group: { _id: "$reportId", count: { $sum: 1 } } },
        ]),
        repos.labCorrections.aggregate<{ _id: unknown; count: number }>([
          {
            $match: {
              userId: dataOwnerId,
              reportId: { $in: reportIds },
              state: { $ne: "pending" },
            },
          },
          { $group: { _id: "$reportId", count: { $sum: 1 } } },
        ]),
      ])
    : [[], []];
  const labCountByReport = new Map(labCounts.map((c) => [String(c._id), c.count]));
  const correctionCountByReport = new Map(correctionCounts.map((c) => [String(c._id), c.count]));
  for (const report of reports) {
    const day = calendarDay(report.reportDate ?? null);
    events.push({
      id: `report:${report._id}`,
      kind: "report",
      title: report.sourceLab ? `Lab report from ${report.sourceLab}` : "Lab report",
      effectiveDay: day || null,
      recordedAt: report.createdAt ? new Date(report.createdAt).toISOString() : null,
      undated: !day,
      source: { type: "report", id: String(report._id), reportId: String(report._id) },
      detail: {
        labCount: labCountByReport.get(String(report._id)) ?? 0,
        correctionCount: correctionCountByReport.get(String(report._id)) ?? 0,
        sourceLab: report.sourceLab ?? null,
      },
    });
  }

  // Corrections: revisions of existing results, never second tests.
  const corrections = await cappedFetch("corrections", 2000, (lim) =>
    repos.labCorrections
      .find(
        scoped
          ? { userId: dataOwnerId, state: { $ne: "pending" }, reportId: { $in: reportIds } }
          : { userId: dataOwnerId, state: { $ne: "pending" } },
      )
      .select("_id labResultId reportId createdAt after")
      .sort({ createdAt: -1 })
      .limit(lim)
      .lean(),
  );
  const labIds = corrections.map((c) => c.labResultId);
  const correctionLabs = labIds.length
    ? await repos.labs
        .find({ _id: { $in: labIds }, userId: dataOwnerId })
        .select("_id date canonicalName test")
        .lean()
    : [];
  const labById = new Map(correctionLabs.map((l) => [String(l._id), l]));
  for (const correction of corrections) {
    const lab = labById.get(String(correction.labResultId));
    const day = lab ? calendarDay(lab.date ?? null) : "";
    const testName =
      (correction.after as { test?: string } | undefined)?.test ??
      lab?.canonicalName ??
      lab?.test ??
      "a result";
    events.push({
      id: `correction:${correction._id}`,
      kind: "correction",
      title: `Correction to ${testName}`,
      effectiveDay: day || null,
      recordedAt: correction.createdAt ? new Date(correction.createdAt).toISOString() : null,
      undated: !day,
      source: {
        type: "correction",
        id: String(correction._id),
        reportId: String(correction.reportId),
        labId: String(correction.labResultId),
      },
      detail: { test: testName },
    });
  }

  // Appointments (scoped by patientId in the repo). No subject
  // binding exists on appointments yet: non-self subjects exclude
  // them (disclosed in coverage) instead of guessing ownership.
  const appointments = includeAccountKinds
    ? await cappedFetch("appointments", 500, (lim) =>
        repos.appointments
          .find({})
          .select("_id date time reason status createdAt")
          .sort({ date: -1, createdAt: -1 })
          .limit(lim)
          .lean(),
      )
    : [];
  for (const appointment of appointments) {
    const day = calendarDay(appointment.date) === appointment.date ? appointment.date : "";
    events.push({
      id: `appointment:${appointment._id}`,
      kind: "appointment",
      title: appointment.reason ? `Appointment — ${appointment.reason}` : "Appointment",
      effectiveDay: day || null,
      recordedAt: appointment.createdAt ? new Date(appointment.createdAt).toISOString() : null,
      undated: !day,
      source: { type: "appointment", id: String(appointment._id) },
      detail: {
        status: appointment.status ?? null,
        date: appointment.date ?? null,
        time: appointment.time ?? null,
      },
    });
  }

  // Consultation notes recorded during F03 visits (text stays in the draft).
  const visitDrafts = await cappedFetch("consultationNotes", 200, (lim) =>
    repos.visitPreparations
      .find(
        scoped
          ? {
              $and: [
                { userId: dataOwnerId, consultationNotes: { $type: "string", $ne: "" } },
                subjFilter,
              ],
            }
          : { userId: dataOwnerId, consultationNotes: { $type: "string", $ne: "" } },
      )
      .select("_id title visitDate updatedAt consultationNotes")
      .sort({ updatedAt: -1 })
      .limit(lim)
      .lean(),
  );
  for (const draft of visitDrafts) {
    if (!String(draft.consultationNotes ?? "").trim()) continue;
    const day =
      draft.visitDate && calendarDay(draft.visitDate) === draft.visitDate ? draft.visitDate : "";
    events.push({
      id: `consultation_note:${draft._id}`,
      kind: "consultation_note",
      title: "Visit notes recorded",
      effectiveDay: day || null,
      recordedAt: draft.updatedAt ? new Date(draft.updatedAt).toISOString() : null,
      undated: !day,
      source: { type: "visitPreparation", id: String(draft._id) },
      detail: { title: draft.title ?? "", visitDate: draft.visitDate ?? null },
    });
  }

  // Medication changes derived from recorded fields only. Medications
  // carry no subject binding yet — excluded for non-self subjects.
  const medications = includeAccountKinds
    ? await cappedFetch("medications", 1000, (lim) =>
        repos.medications
          .find({ userId: dataOwnerId })
          .select("_id name dose status source confirmedAt createdAt endDate updatedAt")
          .sort({ createdAt: -1 })
          .limit(lim)
          .lean(),
      )
    : [];
  for (const med of medications) {
    if (med.confirmedAt && med.status !== "pending") {
      const day = calendarDay(med.confirmedAt);
      events.push({
        id: `medication_confirmed:${med._id}`,
        kind: "medication_confirmed",
        title: `${med.name} confirmed`,
        effectiveDay: day || null,
        recordedAt: new Date(med.confirmedAt).toISOString(),
        undated: !day,
        source: { type: "medication", id: String(med._id) },
        detail: { name: med.name, dose: med.dose ?? null },
      });
    }
    if (med.source === "manual") {
      const day = calendarDay(med.createdAt ?? null);
      events.push({
        id: `medication_added:${med._id}`,
        kind: "medication_added",
        title: `${med.name} added`,
        effectiveDay: day || null,
        recordedAt: med.createdAt ? new Date(med.createdAt).toISOString() : null,
        undated: !day,
        source: { type: "medication", id: String(med._id) },
        detail: { name: med.name, dose: med.dose ?? null },
      });
    }
    if (med.status === "stopped" && med.endDate) {
      const day = calendarDay(med.endDate);
      events.push({
        id: `medication_stopped:${med._id}`,
        kind: "medication_stopped",
        title: `${med.name} stopped (recorded end date)`,
        effectiveDay: day || null,
        recordedAt: med.updatedAt ? new Date(med.updatedAt).toISOString() : null,
        undated: !day,
        source: { type: "medication", id: String(med._id) },
        detail: { name: med.name },
      });
    }
  }

  // Reminder completions: manual retest anchors (N02 complete action).
  // Reminders carry no subject binding yet — excluded for non-self.
  const reminders = includeAccountKinds
    ? await cappedFetch("reminders", 500, (lim) =>
        repos.reminders
          .find({ userId: dataOwnerId })
          .select("_id bundleId analyteState updatedAt")
          .sort({ updatedAt: -1 })
          .limit(lim)
          .lean(),
      )
    : [];
  for (const reminder of reminders) {
    const state = (reminder.analyteState ?? {}) as Record<
      string,
      { anchorOverride?: string } | undefined
    >;
    for (const [analyte, entry] of Object.entries(state)) {
      const day = entry?.anchorOverride ?? "";
      if (!day || calendarDay(day) !== day) continue;
      events.push({
        id: `reminder_completed:${reminder._id}:${analyte}`,
        kind: "reminder_completed" satisfies TimelineKind,
        title: `${analyte} retest marked done`,
        effectiveDay: day,
        recordedAt: reminder.updatedAt ? new Date(reminder.updatedAt).toISOString() : null,
        undated: false,
        source: { type: "reminder", id: String(reminder._id) },
        detail: { analyte, bundleId: reminder.bundleId ?? null },
      });
    }
  }

  const fetchedEvents = events.length;
  const filtered = events.filter((event) => {
    if (kindFilter.size > 0 && !kindFilter.has(event.kind)) return false;
    if (from || to) {
      if (!event.effectiveDay) return false;
      if (from && event.effectiveDay < from) return false;
      if (to && event.effectiveDay > to) return false;
    }
    return true;
  });

  const sorted = sortTimelineEvents(filtered);
  const { page, nextCursor, hasMore } = paginateTimeline(sorted, cursor, limit);

  return NextResponse.json({
    events: page,
    nextCursor,
    hasMore,
    subject: {
      profileId: subject.subjectProfileId,
      isSelf: subject.isSelf,
      viaGrant: subject.viaGrant,
      access: subject.access,
    },
    coverage: {
      totalEvents: filtered.length,
      fetchedEvents,
      truncatedSources,
      subjectExcludedKinds,
      scopeNote:
        "Feed is projected from your own records. Date filters use effective days; undated events appear last without a date filter.",
    },
  });
}
