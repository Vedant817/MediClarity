"use client";

// F03 doctor-visit preparation (Stage 3). Private drafts: concerns,
// notes and consultation notes NEVER enter the packet — the packet
// preview below shows exactly what will be exported (selected
// reports, confirmed medicines, your questions) before any PDF is
// generated.

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Question = { id: string; text: string; discussed: boolean };
type Draft = {
  id: string;
  appointmentId: string | null;
  title: string;
  visitDate: string | null;
  reportIds: string[];
  concerns: string;
  notes: string;
  consultationNotes: string;
  questions: Question[];
  followUp: { text?: string; day?: string; approved?: boolean } | null;
  packetVersions: Record<string, number>;
  status: string;
};
type ReportOption = {
  _id: string;
  reportDate?: string | null;
  createdAt?: string | null;
  sourceLab?: string | null;
};
type AppointmentOption = { _id: string; date: string; time?: string; reason?: string };
type PacketPreview = {
  questions: string[];
  medications: Array<{ name: string; dose: string | null; frequency: string | null }>;
  staleReportIds: string[];
  excludedReportIds: string[];
  reportDays: string[];
  packet: Record<string, unknown> & { labs?: unknown[] };
};

function newQuestionId(): string {
  return `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function dayLabel(report: ReportOption): string {
  const raw = report.reportDate ?? report.createdAt ?? "";
  return raw ? raw.slice(0, 10) : "Unknown date";
}

export default function VisitPreparationPage() {
  const [disabled, setDisabled] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reports, setReports] = useState<ReportOption[]>([]);
  const [appointments, setAppointments] = useState<AppointmentOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  // create form
  const [newTitle, setNewTitle] = useState("");
  const [newDate, setNewDate] = useState("");
  const [newAppointmentId, setNewAppointmentId] = useState("");
  const [newReportIds, setNewReportIds] = useState<string[]>([]);

  // editor
  const [visitView, setVisitView] = useState(false);
  const [newQuestion, setNewQuestion] = useState("");
  const [consultationDraft, setConsultationDraft] = useState("");
  const [preview, setPreview] = useState<PacketPreview | null>(null);
  const [previewStaleConfirmed, setPreviewStaleConfirmed] = useState(false);

  const loadDrafts = useCallback(async () => {
    try {
      const res = await fetch("/api/visit-preparations");
      if (res.status === 404) {
        const body = (await res.json().catch(() => ({}))) as { feature?: string };
        if (body.feature === "visitPreparation") {
          setDisabled(true);
          return;
        }
      }
      if (!res.ok) throw new Error("load failed");
      const data = (await res.json()) as { visitPreparations: Draft[] };
      setDrafts(data.visitPreparations ?? []);
    } catch {
      setLoadError("We couldn't load your visit preparations. Please try again.");
    }
  }, []);

  useEffect(() => {
    void loadDrafts();
    void (async () => {
      try {
        // Bounded pages (100/page) followed to completion so older
        // reports stay selectable for the packet (F-SU-182).
        const fetchAllReports = async (): Promise<ReportOption[]> => {
          const all: ReportOption[] = [];
          let cursor: string | null = null;
          for (let page = 0; page < 20; page += 1) {
            const url = `/api/reports/getReports?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
            const res = await fetch(url, { method: "POST" });
            if (!res.ok) break;
            const data = (await res.json()) as {
              reports: ReportOption[];
              nextCursor?: string | null;
              hasMore?: boolean;
            };
            all.push(...(data.reports ?? []));
            cursor = data.nextCursor ?? null;
            if (!data.hasMore || !cursor) break;
          }
          return all;
        };
        const [allReports, appointmentsRes] = await Promise.all([
          fetchAllReports(),
          fetch("/api/appointments"),
        ]);
        setReports(allReports);
        if (appointmentsRes.ok) {
          const data = (await appointmentsRes.json()) as { appointments: AppointmentOption[] };
          setAppointments(data.appointments ?? []);
        }
      } catch {
        /* options are best-effort; the draft itself still works */
      }
    })();
  }, [loadDrafts]);

  useEffect(() => {
    if (!draft) return;
    const stored = window.localStorage.getItem(`visit-notes-${draft.id}`);
    setConsultationDraft(stored ?? draft.consultationNotes ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id]);

  async function createDraft() {
    setBusy(true);
    setStatus("");
    try {
      const res = await fetch("/api/visit-preparations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTitle.trim(),
          visitDate: newDate || null,
          appointmentId: newAppointmentId || null,
          reportIds: newReportIds,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        visitPreparation?: Draft;
        error?: string;
      };
      if (!res.ok || !data.visitPreparation)
        throw new Error(data.error || "Could not create draft.");
      setDraft(data.visitPreparation);
      setPreview(null);
      void loadDrafts();
      setStatus(
        "Draft created. Add your concerns and questions below — private notes never enter the packet.",
      );
    } catch (reason) {
      setStatus(reason instanceof Error ? reason.message : "Could not create draft.");
    } finally {
      setBusy(false);
    }
  }

  async function patchDraft(patch: Record<string, unknown>, successMessage?: string) {
    if (!draft) return null;
    const res = await fetch(`/api/visit-preparations/${draft.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = (await res.json().catch(() => ({}))) as {
      visitPreparation?: Draft;
      error?: string;
    };
    if (!res.ok || !data.visitPreparation) {
      setStatus(data.error || "Could not save. Your text is still on this screen — try again.");
      return null;
    }
    setDraft(data.visitPreparation);
    if (successMessage) setStatus(successMessage);
    void loadDrafts();
    return data.visitPreparation;
  }

  async function saveEditor() {
    if (!draft) return;
    setBusy(true);
    await patchDraft(
      {
        title: draft.title,
        visitDate: draft.visitDate,
        appointmentId: draft.appointmentId,
        reportIds: draft.reportIds,
        concerns: draft.concerns,
        notes: draft.notes,
        questions: draft.questions,
        followUp: draft.followUp,
        status: draft.status,
      },
      "Saved.",
    );
    setBusy(false);
  }

  async function loadPreview() {
    if (!draft) return;
    setBusy(true);
    setStatus("");
    try {
      const res = await fetch(`/api/visit-preparations/${draft.id}/packet-data`);
      const data = (await res.json().catch(() => ({}))) as PacketPreview & { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not build the packet preview.");
      setPreview(data);
      setPreviewStaleConfirmed(false);
    } catch (reason) {
      setStatus(reason instanceof Error ? reason.message : "Could not build the packet preview.");
    } finally {
      setBusy(false);
    }
  }

  async function downloadPacket() {
    if (!draft || !preview) return;
    if (preview.staleReportIds.length > 0 && !previewStaleConfirmed) {
      setStatus(
        "A selected report changed since this draft was saved. Review the preview and confirm, or re-save the draft selection first.",
      );
      return;
    }
    setBusy(true);
    try {
      const [{ jsPDF }, { buildDoctorPacket }] = await Promise.all([
        import("jspdf"),
        import("@/lib/doctor-packet"),
      ]);
      const pdf = new jsPDF({ unit: "pt", format: "a4" });
      buildDoctorPacket(pdf, preview.packet as never);
      pdf.save(`visit-packet-${draft.visitDate ?? "visit"}.pdf`);
      await patchDraft(
        { refreshPacketVersions: true },
        "Packet downloaded. Source versions refreshed.",
      );
    } catch {
      setStatus("The packet could not be generated. Your draft is unchanged — try again.");
    } finally {
      setBusy(false);
    }
  }

  function moveQuestion(index: number, direction: -1 | 1) {
    if (!draft) return;
    const next = [...draft.questions];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setDraft({ ...draft, questions: next });
  }

  if (disabled) {
    return (
      <div className="container mx-auto p-4">
        <h1 className="text-2xl font-bold mb-4">Visit preparation</h1>
        <p role="alert" className="text-sm text-brand-muted">
          Visit preparation is not enabled yet. Your reports, trends and doctor packet keep working
          as before.
        </p>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-3xl space-y-6 p-4">
      <div>
        <h1 className="text-2xl font-bold">Visit preparation</h1>
        <p className="mt-1 text-sm text-brand-muted">
          Prepare for a doctor visit: pick the reports to bring, write your questions, and export
          one packet. Concerns and private notes stay on this device account only — they are never
          included in the packet.
        </p>
      </div>

      {loadError && (
        <p role="alert" className="text-sm text-rose-700">
          {loadError}
        </p>
      )}
      {status && (
        <p role="status" className="text-sm text-brand-muted">
          {status}
        </p>
      )}

      <section
        aria-label="New draft"
        className="space-y-3 rounded-2xl border border-brand-line bg-card p-4"
      >
        <h2 className="font-semibold">New preparation</h2>
        <div className="flex flex-wrap gap-2">
          <Input
            aria-label="Visit title"
            placeholder="e.g. Diabetes review"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            className="w-full sm:w-64"
          />
          <Input
            aria-label="Visit date"
            type="date"
            value={newDate}
            onChange={(e) => setNewDate(e.target.value)}
          />
          <select
            aria-label="Linked appointment (optional)"
            value={newAppointmentId}
            onChange={(e) => setNewAppointmentId(e.target.value)}
            className="rounded-md border border-brand-line bg-background px-2 py-2 text-sm"
          >
            <option value="">No appointment link</option>
            {appointments.map((a) => (
              <option key={a._id} value={a._id}>
                {a.date} {a.time ?? ""} {a.reason ? `— ${a.reason}` : ""}
              </option>
            ))}
          </select>
        </div>
        <fieldset>
          <legend className="text-sm font-medium">Reports to bring</legend>
          {reports.length === 0 ? (
            <p className="mt-1 text-sm text-brand-muted">
              No reports yet — you can add the draft now and pick reports later.
            </p>
          ) : (
            <div className="mt-2 space-y-1">
              {reports.slice(0, 20).map((r) => (
                <label key={r._id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={newReportIds.includes(r._id)}
                    onChange={(e) =>
                      setNewReportIds((prev) =>
                        e.target.checked ? [...prev, r._id] : prev.filter((id) => id !== r._id),
                      )
                    }
                    className="h-4 w-4 accent-teal-700"
                  />
                  <span>
                    {dayLabel(r)}
                    {r.sourceLab ? ` · ${r.sourceLab}` : ""}
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <Button disabled={busy} onClick={() => void createDraft()}>
          Create draft
        </Button>
        {drafts.length > 0 && (
          <div className="pt-1">
            <label className="text-sm font-medium" htmlFor="existing-draft">
              Open an existing draft
            </label>
            <select
              id="existing-draft"
              aria-label="Open an existing draft"
              value={draft?.id ?? ""}
              onChange={(e) => {
                const found = drafts.find((d) => d.id === e.target.value);
                if (found) {
                  setDraft(found);
                  setPreview(null);
                  setVisitView(false);
                }
              }}
              className="mt-1 block w-full rounded-md border border-brand-line bg-background px-2 py-2 text-sm sm:w-96"
            >
              <option value="">Choose…</option>
              {drafts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title || "Untitled visit"} {d.visitDate ? `· ${d.visitDate}` : ""} ({d.status})
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {draft && visitView && (
        <section
          aria-label="During the visit"
          className="space-y-3 rounded-2xl border border-brand-line bg-card p-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">During the visit</h2>
            <Button variant="outline" size="sm" onClick={() => setVisitView(false)}>
              Back to editing
            </Button>
          </div>
          <p className="text-sm text-brand-muted">
            Source facts from your selected reports are in the packet. Everything you type below is
            your own note and stays private.
          </p>
          {draft.questions.length === 0 ? (
            <p className="text-sm text-brand-muted">No questions saved yet.</p>
          ) : (
            <ol className="space-y-2">
              {draft.questions.map((q, i) => (
                <li key={q.id} className="flex items-start gap-2 text-base">
                  <input
                    type="checkbox"
                    aria-label={`Mark discussed: ${q.text}`}
                    checked={q.discussed}
                    onChange={async (e) => {
                      const updated = draft.questions.map((item) =>
                        item.id === q.id ? { ...item, discussed: e.target.checked } : item,
                      );
                      setDraft({ ...draft, questions: updated });
                      await patchDraft({ questions: updated });
                    }}
                    className="mt-1.5 h-5 w-5 accent-teal-700"
                  />
                  <span className={q.discussed ? "text-brand-muted line-through" : ""}>
                    {i + 1}. {q.text}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3">
            <label className="text-sm font-medium" htmlFor="consultation-notes">
              Notes from this visit (private — kept on this device until you save)
            </label>
            <textarea
              id="consultation-notes"
              value={consultationDraft}
              onChange={(e) => {
                setConsultationDraft(e.target.value);
                window.localStorage.setItem(`visit-notes-${draft.id}`, e.target.value);
              }}
              rows={5}
              className="mt-2 w-full rounded-md border border-brand-line bg-background p-2 text-sm"
              placeholder="What the clinician said, in your words…"
            />
            <div className="mt-2 flex items-center gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={async () => {
                  const saved = await patchDraft(
                    { consultationNotes: consultationDraft },
                    "Visit notes saved to your account.",
                  );
                  if (saved) window.localStorage.removeItem(`visit-notes-${draft.id}`);
                }}
              >
                Save visit notes
              </Button>
              <span className="text-xs text-brand-muted">
                Until saved, notes live only in this browser.
              </span>
            </div>
          </div>
        </section>
      )}

      {draft && !visitView && (
        <section
          aria-label="Draft editor"
          className="space-y-4 rounded-2xl border border-brand-line bg-card p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{draft.title || "Untitled visit"}</h2>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setVisitView(true)}>
                Visit view
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void saveEditor()}>
                Save draft
              </Button>
            </div>
          </div>

          <label className="block text-sm font-medium">
            Your concerns, in your words (private — never exported)
            <textarea
              value={draft.concerns}
              onChange={(e) => setDraft({ ...draft, concerns: e.target.value })}
              rows={3}
              className="mt-1 w-full rounded-md border border-brand-line bg-background p-2 text-sm font-normal"
            />
          </label>
          <label className="block text-sm font-medium">
            Private notes (never exported)
            <textarea
              value={draft.notes}
              onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              rows={3}
              className="mt-1 w-full rounded-md border border-brand-line bg-background p-2 text-sm font-normal"
            />
          </label>

          <div>
            <h3 className="text-sm font-medium">Questions to ask</h3>
            <ol className="mt-2 space-y-2">
              {draft.questions.map((q, i) => (
                <li key={q.id} className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label={`Question ${i + 1}`}
                    value={q.text}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        questions: draft.questions.map((item) =>
                          item.id === q.id ? { ...item, text: e.target.value } : item,
                        ),
                      })
                    }
                    className="w-full grow rounded-md border border-brand-line bg-background px-2 py-1.5 text-sm sm:w-auto"
                  />
                  <label className="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={q.discussed}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          questions: draft.questions.map((item) =>
                            item.id === q.id ? { ...item, discussed: e.target.checked } : item,
                          ),
                        })
                      }
                      className="h-4 w-4 accent-teal-700"
                    />
                    Discussed
                  </label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => moveQuestion(i, -1)}
                    aria-label="Move up"
                  >
                    ↑
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => moveQuestion(i, 1)}
                    aria-label="Move down"
                  >
                    ↓
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        questions: draft.questions.filter((item) => item.id !== q.id),
                      })
                    }
                    aria-label="Delete question"
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ol>
            <div className="mt-2 flex gap-2">
              <Input
                aria-label="New question"
                placeholder="Add a question to ask the doctor"
                value={newQuestion}
                onChange={(e) => setNewQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newQuestion.trim()) {
                    setDraft({
                      ...draft,
                      questions: [
                        ...draft.questions,
                        { id: newQuestionId(), text: newQuestion.trim(), discussed: false },
                      ],
                    });
                    setNewQuestion("");
                  }
                }}
              />
              <Button
                variant="outline"
                disabled={!newQuestion.trim()}
                onClick={() => {
                  setDraft({
                    ...draft,
                    questions: [
                      ...draft.questions,
                      { id: newQuestionId(), text: newQuestion.trim(), discussed: false },
                    ],
                  });
                  setNewQuestion("");
                }}
              >
                Add
              </Button>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-sm font-medium">
              Follow-up you plan to confirm
              <Input
                value={draft.followUp?.text ?? ""}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    followUp: { ...(draft.followUp ?? {}), text: e.target.value },
                  })
                }
                placeholder="e.g. Repeat HbA1c in 3 months"
                className="mt-1"
              />
            </label>
            <label className="text-sm font-medium">
              Follow-up date
              <Input
                type="date"
                value={draft.followUp?.day ?? ""}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    followUp: { ...(draft.followUp ?? {}), day: e.target.value },
                  })
                }
                className="mt-1"
              />
            </label>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.followUp?.approved === true}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  followUp: { ...(draft.followUp ?? {}), approved: e.target.checked },
                })
              }
              className="mt-1 h-4 w-4 accent-teal-700"
            />
            <span>
              I approve this follow-up. It is recorded on the draft only — nothing is booked or
              inferred for you.
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-2 border-t border-brand-line pt-3">
            <Button variant="outline" disabled={busy} onClick={() => void loadPreview()}>
              Preview packet contents
            </Button>
            <Button disabled={busy || !preview} onClick={() => void downloadPacket()}>
              Download packet PDF
            </Button>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.status === "completed"}
                onChange={async (e) => {
                  const next = e.target.checked ? "completed" : "draft";
                  setDraft({ ...draft, status: next });
                  await patchDraft({ status: next });
                }}
                className="h-4 w-4 accent-teal-700"
              />
              Mark visit completed
            </label>
          </div>

          {preview && (
            <div
              aria-label="Packet preview"
              className="rounded-xl border border-brand-line bg-background p-3 text-sm"
            >
              <p className="font-medium">Exactly what the packet will contain</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li>
                  {preview.reportDays.length} selected report
                  {preview.reportDays.length === 1 ? "" : "s"}
                  {preview.reportDays.length ? ` (${preview.reportDays.join(", ")})` : ""}
                </li>
                <li>
                  {preview.packet.labs?.length ?? 0} structured results from those reports only
                </li>
                <li>
                  {preview.medications.length} confirmed medicine
                  {preview.medications.length === 1 ? "" : "s"}
                  {preview.medications.length
                    ? `: ${preview.medications.map((m) => m.name).join(", ")}`
                    : ""}
                </li>
                <li>{preview.questions.length} of your questions, in your order</li>
              </ul>
              {preview.excludedReportIds.length > 0 && (
                <p role="alert" className="mt-2 text-rose-700">
                  {preview.excludedReportIds.length} selected report(s) no longer exist and will be
                  left out. Re-save the selection to fix this.
                </p>
              )}
              {preview.staleReportIds.length > 0 && (
                <div role="alert" className="mt-2 text-amber-800">
                  <p>
                    A selected report changed since this draft was saved. The preview above is fresh
                    — confirm to export from it, which refreshes the draft&apos;s versions.
                  </p>
                  <label className="mt-1 flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={previewStaleConfirmed}
                      onChange={(e) => setPreviewStaleConfirmed(e.target.checked)}
                      className="h-4 w-4 accent-teal-700"
                    />
                    I reviewed the fresh preview
                  </label>
                </div>
              )}
              <p className="mt-2 text-xs text-brand-muted">
                Originals stay one tap away in{" "}
                <a className="underline" href="/dashboard/reports">
                  your reports
                </a>
                . Private concerns and notes are not in this packet.
              </p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
