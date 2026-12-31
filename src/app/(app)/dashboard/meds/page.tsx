"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Crown, Pill, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import AiDisclaimer from "@/components/AiDisclaimer";
import { withSubjectParam } from "@/lib/active-subject";

type MedicationReport = {
  _id: string;
  sourceLab: string | null;
  reportDate: string | null;
  createdAt: string;
};
type Medication = {
  _id: string;
  name: string;
  dose?: string;
  frequency?: string;
  status: "active" | "stopped" | "pending";
  source: "ocr" | "manual";
  printedText?: string;
  report?: MedicationReport | null;
};

type CoverageEntry = {
  id: string;
  name: string;
  state: "checked" | "unsupported" | "unavailable";
  labelSource: string | null;
  labelAsOf: string | null;
};
type Signal = { medicines: string[]; message: string; source: string };

function reportLabel(report: MedicationReport) {
  const date = report.reportDate ?? report.createdAt;
  const formatted = new Date(date).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return report.sourceLab ? `${report.sourceLab} · ${formatted}` : formatted;
}

export default function MedicationsPage() {
  const [medications, setMedications] = useState<Medication[]>([]);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [coverage, setCoverage] = useState<CoverageEntry[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [duplicatePrompt, setDuplicatePrompt] = useState<string | null>(null);
  const [paywalled, setPaywalled] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [planKnown, setPlanKnown] = useState(false);
  const [loadingMeds, setLoadingMeds] = useState(true);
  const [loadingSignals, setLoadingSignals] = useState(true);
  const [signalError, setSignalError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [togglingIds, setTogglingIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ name: "", dose: "", frequency: "" });

  // Medicines render first; the slower FDA interaction review streams in
  // afterwards so the list never waits on it — and the empty message only
  // appears after loading finishes, never as a flash.
  const refresh = useCallback(async () => {
    setError("");
    setSignalError("");
    try {
      const medsResponse = await fetch(withSubjectParam("/api/meds"));
      if (medsResponse.status === 402) {
        setPaywalled(true);
        setLoadingMeds(false);
        setLoadingSignals(false);
        return;
      }
      setPaywalled(false);
      let medsList: Medication[] = [];
      if (medsResponse.ok) {
        const data = await medsResponse.json();
        medsList = data.medications ?? [];
        setMedications(medsList);
        // Plan rides the meds response now (was a separate
        // /api/user-data fetch): free = downgrade read-only.
        if (typeof data.plan === "string") setReadOnly(data.plan === "free");
      } else {
        setError("We couldn't load your medications. Please try again.");
      }
      setLoadingMeds(false);
      // Nothing to check with zero medicines (wave-1 strong QA W20): skip
      // the call entirely instead of manufacturing an unavailable error.
      if (medsList.length === 0) {
        setLoadingSignals(false);
        return;
      }
      const signalsResponse = await fetch("/api/meds/interactions");
      if (signalsResponse.ok) {
        const data = await signalsResponse.json();
        setSignals(data.signals ?? []);
        setCoverage(Array.isArray(data.coverage) ? data.coverage : []);
        setPendingCount(typeof data.pendingCount === "number" ? data.pendingCount : 0);
      } else if (signalsResponse.status === 402) {
        // Gated is not down: say so plainly instead of crying outage.
        setSignalError(
          "Interaction checking is part of Pro. Always verify combinations with your pharmacist.",
        );
      } else {
        setSignalError(
          "FDA interaction check is temporarily unavailable. Always verify combinations with your pharmacist.",
        );
      }
    } catch {
      setError("We couldn't load your medications. Check your connection and try again.");
    } finally {
      setLoadingMeds(false);
      setLoadingSignals(false);
      // Plan-known settles with the meds load itself (success, empty,
      // paywalled, or failed) so edit controls never wait on a
      // second request: downgrade read-only comes from the plan
      // embedded in the meds response above.
      setPlanKnown(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  const editingBlocked = paywalled || readOnly;
  const pendingMedications = medications.filter((m) => m.status === "pending");
  const visibleMedications = medications.filter((m) => m.status !== "pending");

  async function addMedication(event: FormEvent, allowDuplicate = false) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/meds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, confirmDuplicate: allowDuplicate }),
      });
      if (response.status === 402) {
        setPaywalled(true);
        return;
      }
      if (response.status === 409) {
        const data = await response.json().catch(() => ({}));
        if (data?.code === "POSSIBLE_DUPLICATE") {
          setDuplicatePrompt(data.existing?.name ?? "a similar medicine");
          return;
        }
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(data.error || "Could not add medication. Please try again.");
        return;
      }
      setDuplicatePrompt(null);
      setForm({ name: "", dose: "", frequency: "" });
      await refresh();
    } catch {
      setError("Could not add medication. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmMedication(
    medication: Medication,
    decision: "current" | "previous" | "incorrect",
  ) {
    if (confirmingId) return;
    setConfirmingId(medication._id);
    setError("");
    try {
      const response = await fetch("/api/meds/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: medication._id, decision }),
      });
      if (response.status === 402) {
        setPaywalled(true);
        return;
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(data.error || "Could not confirm this medicine. Please try again.");
        return;
      }
      await refresh();
    } catch {
      setError("Could not confirm this medicine. Check your connection and try again.");
    } finally {
      setConfirmingId(null);
    }
  }

  async function toggleMedication(medication: Medication) {
    if (togglingIds.includes(medication._id)) return;
    setTogglingIds((prev) => [...prev, medication._id]);
    setError("");
    try {
      const response = await fetch("/api/meds", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: medication._id,
          status: medication.status === "active" ? "stopped" : "active",
        }),
      });
      if (response.status === 402) {
        setPaywalled(true);
        return;
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(data.error || "Could not update medication status. Please try again.");
        return;
      }
      await refresh();
    } catch {
      setError("Could not update medication status. Check your connection and try again.");
    } finally {
      setTogglingIds((prev) => prev.filter((id) => id !== medication._id));
    }
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <header className="border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Medication record
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Medicines found in reports</h1>
        <p className="mt-2 text-brand-muted">
          Confirm OCR-derived entries against the prescription or packaging.
        </p>
      </header>
      {error && (
        <div
          className="flex flex-wrap items-center gap-3 border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
          role="alert"
        >
          <span>{error}</span>
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      )}
      {editingBlocked && (
        <section className="flex flex-col gap-3 border border-brand-teal/30 bg-brand-mint p-5 sm:flex-row sm:items-center">
          <Crown className="h-6 w-6 shrink-0 text-brand-teal" />
          <div className="flex-1">
            <h2 className="font-semibold text-brand-pine">
              Editing your medication record needs Pro
            </h2>
            <p className="mt-1 text-sm text-brand-pine">
              Your existing medication record stays readable below. Upgrade to add or change entries
              and check them against your reports.
            </p>
          </div>
          <Button asChild className="bg-brand-teal hover:bg-brand-teal-deep">
            <Link href="/pricing">Compare plans</Link>
          </Button>
        </section>
      )}
      {!editingBlocked && planKnown && (
        <form
          onSubmit={addMedication}
          className="grid gap-3 border border-brand-line bg-card p-5 shadow-sm md:grid-cols-[1fr_160px_1fr_auto]"
        >
          <Input
            aria-label="Medicine name"
            placeholder="Medicine name"
            required
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
          <Input
            aria-label="Dose"
            placeholder="Dose"
            value={form.dose}
            onChange={(event) => setForm({ ...form, dose: event.target.value })}
          />
          <Input
            aria-label="Frequency"
            placeholder="Frequency"
            value={form.frequency}
            onChange={(event) => setForm({ ...form, frequency: event.target.value })}
          />
          <Button disabled={submitting} className="bg-brand-teal hover:bg-brand-teal-deep">
            {submitting ? "Adding…" : "Add medicine"}
          </Button>
        </form>
      )}
      {duplicatePrompt && (
        <p role="alert" className="border border-brand-line bg-muted p-3 text-sm text-brand-pine">
          {duplicatePrompt} is already on your active list.{" "}
          <button
            type="button"
            disabled={submitting}
            className="font-semibold text-brand-teal underline disabled:opacity-50"
            onClick={() =>
              void addMedication({ preventDefault: () => undefined } as FormEvent, true)
            }
          >
            Add it anyway
          </button>
        </p>
      )}
      {loadingSignals && !paywalled && (
        <p className="text-xs text-brand-muted" aria-live="polite">
          Checking medicine combinations against FDA labels…
        </p>
      )}
      {signalError && !paywalled && (
        <p className="border border-brand-line bg-muted p-3 text-xs text-brand-muted" role="status">
          {signalError}
        </p>
      )}
      {signals.length > 0 && (
        <section className="border border-amber-300 bg-amber-50 p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-5 w-5" /> Review with a pharmacist
          </h2>
          {signals.map((signal, index) => (
            <p
              key={`${signal.medicines.join("|")}-${index}`}
              className="mt-2 text-sm text-amber-950"
            >
              {signal.message}
            </p>
          ))}
        </section>
      )}
      {coverage.length > 0 && (
        <p role="status" className="text-xs text-brand-muted">
          Checked {coverage.filter((c) => c.state === "checked").length} of {coverage.length} active
          medicines against FDA labels.
          {coverage.some((c) => c.state === "unsupported") &&
            ` No FDA label found for: ${coverage
              .filter((c) => c.state === "unsupported")
              .map((c) => c.name)
              .join(", ")}.`}
          {coverage.some((c) => c.state === "unavailable") &&
            ` Label lookup unavailable for: ${coverage
              .filter((c) => c.state === "unavailable")
              .map((c) => c.name)
              .join(", ")}.`}
          {pendingCount > 0 &&
            ` ${pendingCount} extracted mention${pendingCount === 1 ? "" : "s"} awaiting your confirmation ${pendingCount === 1 ? "is" : "are"} not checked yet.`}
        </p>
      )}

      {pendingMedications.length > 0 && (
        <section
          aria-label="Medicines to confirm"
          className="divide-y border border-amber-300 bg-amber-50 shadow-sm"
        >
          <div className="p-5">
            <h2 className="font-semibold text-amber-950">Found in your reports — please confirm</h2>
            <p className="mt-1 text-sm text-amber-950">
              These were read from your reports. Confirm only what you actually take; unconfirmed
              mentions are not counted as active or checked for interactions.
            </p>
          </div>
          {pendingMedications.map((medication) => (
            <article key={medication._id} className="flex flex-wrap items-center gap-4 p-5">
              <Pill className="h-5 w-5 shrink-0 text-brand-teal" aria-hidden />
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold">{medication.printedText || medication.name}</h3>
                <p className="text-sm text-brand-muted">
                  {[medication.dose, medication.frequency].filter(Boolean).join(" · ") ||
                    "Dose not recorded"}
                  {medication.report ? ` · ${reportLabel(medication.report)}` : ""}
                </p>
              </div>
              {!editingBlocked && planKnown ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={confirmingId === medication._id}
                    onClick={() => void confirmMedication(medication, "current")}
                  >
                    I take this
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={confirmingId === medication._id}
                    onClick={() => void confirmMedication(medication, "previous")}
                  >
                    Took it before
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={confirmingId === medication._id}
                    onClick={() => void confirmMedication(medication, "incorrect")}
                  >
                    Not mine
                  </Button>
                </div>
              ) : (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-900">
                  To confirm
                </span>
              )}
            </article>
          ))}
        </section>
      )}

      {
        <section
          className="divide-y border border-brand-line bg-card shadow-sm"
          aria-busy={loadingMeds}
        >
          {loadingMeds ? (
            <div className="space-y-4 p-5" aria-label="Loading medicines">
              {[0, 1, 2].map((index) => (
                <div key={index} className="flex items-center gap-4">
                  <Skeleton className="h-5 w-5 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-64" />
                  </div>
                  <Skeleton className="h-9 w-28" />
                </div>
              ))}
            </div>
          ) : (
            <>
              {visibleMedications.map((medication) => (
                <article key={medication._id} className="flex flex-wrap items-center gap-4 p-5">
                  <Pill className="h-5 w-5 shrink-0 text-brand-teal" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-semibold">{medication.name}</h2>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          medication.status === "active"
                            ? "bg-brand-mint text-brand-teal-deep"
                            : medication.status === "pending"
                              ? "bg-amber-100 text-amber-900"
                              : "bg-muted text-brand-muted"
                        }`}
                      >
                        {medication.status === "active"
                          ? "Active"
                          : medication.status === "pending"
                            ? "To confirm"
                            : "Stopped"}
                      </span>
                    </div>
                    <p className="text-sm text-brand-muted">
                      {[medication.dose, medication.frequency].filter(Boolean).join(" · ") ||
                        "Dose not recorded"}{" "}
                      · {medication.source}
                    </p>
                    {medication.report ? (
                      <p className="mt-1 text-xs text-brand-muted">
                        From report ·{" "}
                        <Link
                          href="/dashboard/reports"
                          className="font-medium text-brand-teal hover:underline"
                        >
                          {reportLabel(medication.report)}
                        </Link>
                      </p>
                    ) : medication.source === "ocr" ? (
                      <p className="mt-1 text-xs text-brand-muted">
                        From report · original report no longer available
                      </p>
                    ) : null}
                  </div>
                  {!editingBlocked && planKnown ? (
                    <Button
                      variant="outline"
                      disabled={togglingIds.includes(medication._id)}
                      onClick={() => void toggleMedication(medication)}
                    >
                      {medication.status === "active" ? "Mark stopped" : "Mark active"}
                    </Button>
                  ) : null}
                </article>
              ))}
              {visibleMedications.length === 0 && (
                <p className="p-8 text-center text-brand-muted">
                  {editingBlocked
                    ? "No medicines recorded. Upload a report that lists medicines to build your record."
                    : "No medicines recorded. Add one or upload a report that lists medicines."}
                </p>
              )}
            </>
          )}
        </section>
      }
      <AiDisclaimer variant="meds" className="text-xs text-brand-muted" />
    </main>
  );
}
