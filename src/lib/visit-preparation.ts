/**
 * F03 doctor-visit preparation (Stage 3, reliability plan §6).
 *
 * Privacy shape: `concerns` / `notes` / `consultationNotes` are the
 * patient's private words. They live on the draft but are NEVER
 * copied into packet payloads — `buildPacketPayload` below is the
 * only path from a draft to a packet, and it selects fields
 * explicitly (questions + confirmed medicines + selected reports'
 * labs/summaries only).
 *
 * Freshness shape: selected reports are re-resolved on every packet
 * build, and `packetVersions` (reportId -> labsVersion at save)
 * tells the UI when a source changed since the draft was saved, so
 * a new preview is required before exporting (plan "Packet" bullet).
 */
import type { Types } from "mongoose";
import Appointment from "@/models/appointment";
import LabResult from "@/models/labResult";
import Medication from "@/models/medication";
import Report from "@/models/report";
import type { VisitQuestion } from "@/models/visitPreparation";

export const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;
export const MAX_VISIT_REPORTS = 20;
export const MAX_VISIT_QUESTIONS = 50;

export type SelectedReport = {
  _id: Types.ObjectId;
  /** F01 subject profile (absent/null = account holder self). */
  profileId?: Types.ObjectId | null;
  labsVersion?: number | null;
  summaryLabsVersion?: number | null;
  reportDate?: Date | null;
  createdAt: Date;
  summary?: string | null;
  summaryDegraded?: boolean | null;
  sourceLab?: string | null;
};

function reportDayOf(report: SelectedReport): Date {
  return report.reportDate ?? report.createdAt;
}

/**
 * Validate an appointment/report selection against ownership.
 * Foreign, deleted, or malformed ids all collapse to one generic
 * failure so existence of other tenants' records is not leaked.
 */
export async function validateVisitSelection(
  userId: string,
  selection: { appointmentId?: string | null; reportIds?: string[] },
): Promise<{ ok: true; reports: SelectedReport[] } | { ok: false; error: string; code: string }> {
  const reportIds = [...new Set(selection.reportIds ?? [])];
  if (reportIds.length > MAX_VISIT_REPORTS) {
    return { ok: false, error: "Too many selected reports", code: "SELECTION_TOO_LARGE" };
  }
  if (reportIds.some((id) => !OBJECT_ID_RE.test(id))) {
    return { ok: false, error: "Selected reports could not be found", code: "SELECTION_INVALID" };
  }
  if (selection.appointmentId) {
    if (!OBJECT_ID_RE.test(selection.appointmentId)) {
      return { ok: false, error: "Appointment could not be found", code: "SELECTION_INVALID" };
    }
    const appointment = await Appointment.findOne({
      _id: selection.appointmentId,
      patientId: userId,
    }).select("_id");
    if (!appointment) {
      return { ok: false, error: "Appointment could not be found", code: "SELECTION_INVALID" };
    }
  }
  if (reportIds.length === 0) return { ok: true, reports: [] };
  const reports = (await Report.find({
    _id: { $in: reportIds },
    userId,
    deletedAt: null,
  })
    .select(
      "labsVersion summaryLabsVersion reportDate createdAt summary summaryDegraded sourceLab profileId",
    )
    .lean()) as unknown as SelectedReport[];
  if (reports.length !== reportIds.length) {
    return { ok: false, error: "Selected reports could not be found", code: "SELECTION_INVALID" };
  }
  reports.sort((a, b) => reportDayOf(a).getTime() - reportDayOf(b).getTime());
  return { ok: true, reports };
}

export function snapshotPacketVersions(reports: SelectedReport[]): Record<string, number> {
  return Object.fromEntries(reports.map((r) => [String(r._id), r.labsVersion ?? 0]));
}

export function normalizeQuestions(input: unknown): VisitQuestion[] | null {
  if (!Array.isArray(input)) return null;
  if (input.length > MAX_VISIT_QUESTIONS) return null;
  const seen = new Set<string>();
  const questions: VisitQuestion[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return null;
    const q = raw as Record<string, unknown>;
    const id = typeof q.id === "string" ? q.id.trim() : "";
    const text = typeof q.text === "string" ? q.text.trim() : "";
    if (!id || id.length > 64 || !text || text.length > 500) return null;
    if (seen.has(id)) return null;
    seen.add(id);
    questions.push({
      id,
      text,
      discussed: q.discussed === true,
      ...(q.sourceEvidence !== undefined && q.sourceEvidence !== null
        ? { sourceEvidence: q.sourceEvidence }
        : {}),
    });
  }
  return questions;
}

export type VisitDraftDoc = {
  _id: unknown;
  userId: string;
  profileId?: unknown;
  appointmentId?: unknown;
  title?: string | null;
  visitDate?: string | null;
  reportIds?: unknown[];
  concerns?: string | null;
  notes?: string | null;
  consultationNotes?: string | null;
  questions?: VisitQuestion[];
  followUp?: { text?: string; day?: string; approved?: boolean } | null;
  packetVersions?: Record<string, number> | null;
  status?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

export function serializeVisitDraft(draft: VisitDraftDoc) {
  return {
    id: String(draft._id),
    profileId: draft.profileId ? String(draft.profileId) : null,
    appointmentId: draft.appointmentId ? String(draft.appointmentId) : null,
    title: draft.title ?? "",
    visitDate: draft.visitDate ?? null,
    reportIds: (draft.reportIds ?? []).map(String),
    concerns: draft.concerns ?? "",
    notes: draft.notes ?? "",
    consultationNotes: draft.consultationNotes ?? "",
    questions: draft.questions ?? [],
    followUp: draft.followUp ?? null,
    packetVersions: draft.packetVersions ?? {},
    status: draft.status ?? "draft",
    createdAt: draft.createdAt ? new Date(draft.createdAt).toISOString() : null,
    updatedAt: draft.updatedAt ? new Date(draft.updatedAt).toISOString() : null,
  };
}

/**
 * Resolve a draft into the packet payload. Field-selective by
 * construction: private draft text (concerns/notes/consultation
 * notes) cannot appear here because it is never read in this
 * function. Only confirmed (active) medicines are included;
 * pending extracted mentions are excluded (M01).
 */
export async function buildVisitPacketPayload(
  userId: string,
  draft: VisitDraftDoc,
  subject?: { vaultEnabled: boolean; isSelf: boolean; subjectProfileId: string | null },
) {
  const reportIds = (draft.reportIds ?? []).map(String);
  const fetched = (
    reportIds.length
      ? ((await Report.find({ _id: { $in: reportIds }, userId, deletedAt: null })
          .select(
            "labsVersion summaryLabsVersion reportDate createdAt summary summaryDegraded sourceLab profileId",
          )
          .lean()) as unknown as SelectedReport[])
      : []
  ).sort((a, b) => reportDayOf(a).getTime() - reportDayOf(b).getTime());
  // F01 mixed-scope guard: with the vault on, reports belonging to a
  // different subject of the same account never enter the packet —
  // they surface as excludedReportIds below, not as silent inclusions.
  const reports =
    subject?.vaultEnabled === true
      ? fetched.filter((r) =>
          subject.isSelf
            ? r.profileId == null || String(r.profileId) === subject.subjectProfileId
            : String(r.profileId ?? "") === subject.subjectProfileId,
        )
      : fetched;

  const foundIds = new Set(reports.map((r) => String(r._id)));
  const excludedReportIds = reportIds.filter((id) => !foundIds.has(id));
  const snapshot = draft.packetVersions ?? {};
  const staleReportIds = reports
    .filter((r) => snapshot[String(r._id)] !== (r.labsVersion ?? 0))
    .map((r) => String(r._id));

  // One batched labs find for every selected report (was one query
  // per report, awaited serially — 10WH hunt measured ~3.5-4.2x),
  // regrouped per report below. The global date/canonical sort
  // preserves each bucket's order. Medications are independent and
  // fetch in the same round.
  const [allLabRows, medications] = await Promise.all([
    reports.length
      ? LabResult.find({ reportId: { $in: reports.map((r) => r._id) }, userId })
          .select(
            "reportId test canonicalName value unit ucumUnit loinc localCode refMin refMax flag labMarkedCritical date sourceLab source",
          )
          .sort({ date: -1, canonicalName: 1 })
          .lean()
      : Promise.resolve([]),
    Medication.find({ userId, status: "active" })
      .select("name dose frequency")
      .sort({ name: 1 })
      .lean(),
  ]);
  const rowsByReport = new Map<string, typeof allLabRows>();
  for (const row of allLabRows) {
    const key = String(row.reportId);
    const bucket = rowsByReport.get(key) ?? [];
    bucket.push(row);
    rowsByReport.set(key, bucket);
  }

  const labs: Array<Record<string, unknown>> = [];
  for (const report of reports) {
    const rows = rowsByReport.get(String(report._id)) ?? [];
    for (const row of rows) {
      labs.push({
        test: row.test,
        canonicalName: row.canonicalName ?? null,
        value: row.value,
        unit: row.unit ?? null,
        ucumUnit: (row as { ucumUnit?: string }).ucumUnit ?? null,
        loinc: (row as { loinc?: string }).loinc ?? null,
        localCode: (row as { localCode?: string }).localCode ?? null,
        refMin: row.refMin ?? null,
        refMax: row.refMax ?? null,
        flag: row.flag,
        labMarkedCritical: row.labMarkedCritical ?? null,
        date: row.date ? new Date(row.date as Date).toISOString() : null,
        sourceLab: row.sourceLab ?? null,
        source: row.source ?? null,
      });
    }
  }

  const summary = reports
    .map((r) => {
      const text = (r.summary ?? "").trim();
      if (!text) return "";
      const day = reportDayOf(r).toISOString().slice(0, 10);
      const label = r.sourceLab ? `${day} - ${r.sourceLab}` : day;
      return `## Report from ${label}\n\n${text}`;
    })
    .filter(Boolean)
    .join("\n\n");

  const first = reports[0];
  return {
    questions: (draft.questions ?? []).map((q) => q.text),
    medications: medications.map((m) => ({
      name: m.name,
      dose: m.dose ?? null,
      frequency: m.frequency ?? null,
    })),
    staleReportIds,
    excludedReportIds,
    reportDays: reports.map((r) => reportDayOf(r).toISOString().slice(0, 10)),
    packet: {
      createdAt: first ? first.createdAt.toISOString() : new Date().toISOString(),
      reportDay: first ? reportDayOf(first).toISOString() : null,
      summary,
      summaryDegraded: reports.some((r) => r.summaryDegraded === true),
      summaryStale: reports.some((r) => (r.summaryLabsVersion ?? 0) < (r.labsVersion ?? 0)),
      labs,
      visitQuestions: (draft.questions ?? []).map((q) => q.text),
      medications: medications.map((m) => ({
        name: m.name,
        dose: m.dose ?? null,
        frequency: m.frequency ?? null,
      })),
    },
  };
}
