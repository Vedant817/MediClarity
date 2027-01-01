"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useSessionIdentity } from "@/components/SessionIdentity";
import { toast } from "sonner";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Braces, CalendarIcon, Copy, Download, FileText, Share2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import MarkdownLazy from "@/components/MarkdownLazy";
import { toPlainExcerpt } from "@/lib/summary-excerpt";
import { getStoredSubjectProfileId, withSubjectParam } from "@/lib/active-subject";
import CriticalValuesBanner from "@/components/CriticalValuesBanner";
import type { CriticalLevel } from "@/lib/critical-level";
import { formatReferenceRange } from "@/lib/range-display";
import {
  correctedPrintedForm,
  formatConvertedValue,
  printedReferenceBounds,
  roundConvertedDisplay,
} from "@/lib/lab-display";
import { paywallDialogFeedback } from "@/lib/paywall-feedback";
import { deriveValues } from "@/lib/derived-values";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import LabValue from "@/components/LabValue";
import PaywallCard from "@/components/PaywallCard";
import type { GatedFeature } from "@/lib/paywall";
import AiDisclaimer from "@/components/AiDisclaimer";
import { aiDisclaimer } from "@/lib/disclaimers";

/**
 * The stored summary ends with the summary-variant disclaimer (appended at
 * generation time), and this dialog ALSO renders AiDisclaimer under the
 * tabs — showing both stacked the same notice two-to-three times (wave-1
 * strong QA W07). Strip the in-text copy at display; the dialog-level
 * notice remains the single visible one. Stored text is untouched.
 */
function stripTrailingSummaryDisclaimer(text: string): string {
  const notice = aiDisclaimer("summary");
  const trimmed = text.trimEnd();
  return trimmed.endsWith(notice)
    ? trimmed.slice(0, trimmed.length - notice.length).trimEnd()
    : text;
}
// Served from /public/pdf.worker.mjs (synced by scripts/ops/sync-pdf-worker.mjs
// on predev/prebuild) so the source-highlight canvas works identically under
// Turbopack dev (e2e) and Webpack production builds without bundler-only rules.
const PDF_WORKER_URL = "/pdf.worker.mjs";

// Three.js and its loaders are heavy and only needed on the visual tab, so
// they load on demand instead of in the route's initial chunk.
const ReportVisualize = dynamic(() => import("@/components/anatomy/ReportVisualize"), {
  ssr: false,
  loading: () => <div className="h-64 animate-pulse rounded-lg bg-muted" aria-busy="true" />,
});

type Lab = {
  _id: string;
  __v?: number;
  canonicalName: string;
  test: string;
  value: number;
  unit?: string;
  ucumUnit?: string | null;
  loinc?: string | null;
  localCode?: string | null;
  canonicalValue?: number | null;
  original?: { value: number; unit?: string | null; refMin?: number; refMax?: number } | null;
  refMin?: number;
  refMax?: number;
  refText?: string | null;
  bandLabel?: string | null;
  flagAsPrinted?: "normal" | "high" | "low" | null;
  flagDiscrepancy?: boolean;
  correctionCount?: number;
  confidence?: "text" | "ocr" | "corrected";
  normalization?: { unitConverted?: boolean | null; conversionFactor?: number | null } | null;
  unitConflict?: boolean;
  sourceSpan?: { page: number; x: number; y: number; w: number; h: number; quote: string } | null;
  flag: "normal" | "high" | "low" | "unknown";
  valueGrounded?: boolean;
  sourceLab?: string;
  source?: string | null;
  labMarkedCritical?: boolean | null;
};
type EducationCard = { _id: string; title: string; summary: string };

type Report = {
  _id: string;
  fileUrl: string;
  // Full markdown summary (detail route only); list rows carry
  // summaryExcerpt instead (server-derived, ~220 chars).
  summary?: string;
  summaryExcerpt?: string;
  summaryDegraded?: boolean;
  summaryStale?: boolean;
  summaryDegradationReason?: string;
  patientMismatch?: boolean;
  sensitivityFlags?: string[];
  correctionCount?: number;
  reportDate?: string | null;
  createdAt: string;
  labs?: Lab[];
  education?: EducationCard[];
  // Server-computed critical selection (detail route, ADR-0028 addendum).
  criticalLabs?: Array<{ _id: string | null; directive: string; level: CriticalLevel }>;
};

const SENSITIVITY_LABELS: Record<string, string> = {
  pregnancy_mentioned: "pregnancy",
  pediatric_patient: "children",
  elderly_patient: "older adults",
};

/**
 * Display-only rounding for converted rows in the labs table: server-side
 * conversion stores toPrecision(8) values (e.g. LDL 2.8704422 mmol/L),
 * while printed sibling rows show the lab's own precision. Converted
 * values render at max 2 decimals, matching their siblings. Formatting
 * only — stored value/unit semantics are unchanged and no conversion is
 * invented here.
 */
function isConvertedRow(lab: Lab): boolean {
  const originalUnit = lab.original?.unit?.trim().toLowerCase();
  const storedUnit = lab.unit?.trim().toLowerCase();
  return Boolean(originalUnit && storedUnit && originalUnit !== storedUnit);
}

function displayValue(lab: Lab): number {
  // Corrected rows pass the RAW stored value through: labDisplayOptions
  // inverse-converts it to the printed unit the correction was entered in
  // (wave-2 regression: rounding here first corrupted the inverse).
  if ((lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected") return lab.value;
  return isConvertedRow(lab) ? roundConvertedDisplay(lab.value) : lab.value;
}

function displayCanonicalValue(lab: Lab): number | null | undefined {
  return isConvertedRow(lab) && lab.canonicalValue != null
    ? roundConvertedDisplay(lab.canonicalValue)
    : lab.canonicalValue;
}

/**
 * Tap-to-highlight source panel (Goal 5/7 extraction trust): renders
 * the born-digital PDF page holding the value and overlays the stored
 * span. Falls back to the exact source quote when the PDF cannot be
 * rendered in-browser (CORS/parse), and says so plainly.
 */
function SourcePanel({ lab, fileUrl }: { lab: Lab; fileUrl: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [pagePoints, setPagePoints] = useState<{ w: number; h: number } | null>(null);
  const span = lab.sourceSpan ?? null;

  useEffect(() => {
    if (!span) return;
    let cancelled = false;
    (async () => {
      let doc: {
        getPage(n: number): Promise<{
          getViewport(a: { scale: number }): { width: number; height: number };
          render(a: {
            canvasContext: CanvasRenderingContext2D;
            viewport: { width: number; height: number };
          }): { promise: Promise<void> };
        }>;
        destroy(): Promise<void>;
      } | null = null;
      try {
        type PdfViewport = { width: number; height: number };
        type PdfPage = {
          getViewport(a: { scale: number }): PdfViewport;
          render(a: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }): {
            promise: Promise<void>;
          };
        };
        type PdfDoc = { getPage(n: number): Promise<PdfPage>; destroy(): Promise<void> };
        type PdfJs = {
          GlobalWorkerOptions: { workerSrc: string };
          getDocument(a: { url: string }): { promise: Promise<PdfDoc> };
        };
        const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJs;
        pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;
        doc = await pdfjs.getDocument({ url: fileUrl }).promise;
        if (cancelled) return;
        const page = await doc.getPage(span.page);
        const viewport1 = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 2 });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        await page.render({ canvasContext: ctx, viewport }).promise;
        if (!cancelled) setPagePoints({ w: viewport1.width, h: viewport1.height });
      } catch {
        if (!cancelled)
          setRenderError(
            "The PDF page could not be rendered here — the exact source text is shown above.",
          );
      } finally {
        await doc?.destroy().catch(() => {});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [span, fileUrl]);

  if (!span) {
    return (
      <div
        className="mt-3 rounded-md border border-brand-line bg-card p-3 text-sm text-brand-muted"
        role="status"
      >
        We couldn&apos;t pinpoint this value in the uploaded file, so there is no source highlight
        to show (photo/scan extraction has no page positions). Please verify it against your report
        using “View Full Report Here” above.
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-md border border-brand-line bg-card p-3" role="status">
      <p className="text-xs font-semibold uppercase tracking-wide text-brand-teal">
        Source · page {span.page}
      </p>
      <p className="mt-1 text-sm text-brand-pine">“{span.quote}”</p>
      {renderError ? (
        <p className="mt-2 text-xs text-brand-muted">{renderError}</p>
      ) : (
        <div className="relative mt-2 max-h-96 overflow-auto border border-brand-line">
          <canvas ref={canvasRef} className="block h-auto w-full" />
          {pagePoints ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute rounded-sm bg-amber-300/50 outline outline-2 outline-amber-500"
              style={{
                left: `${(span.x / pagePoints.w) * 100}%`,
                top: `${(span.y / pagePoints.h) * 100}%`,
                width: `${(span.w / pagePoints.w) * 100}%`,
                height: `${(span.h / pagePoints.h) * 100}%`,
              }}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

export default function ReportsPage() {
  const [reports, setReports] = useState<Report[]>([]);
  const [selectedReport, setSelectedReport] = useState<Report | null>(null);
  const { userId } = useSessionIdentity();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [shareEmail, setShareEmail] = useState("");
  const [shareUrl, setShareUrl] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchVerifiedOnly, setSearchVerifiedOnly] = useState(false);
  const [searchSharedOnly, setSearchSharedOnly] = useState(false);
  const [searchResults, setSearchResults] = useState<Array<{
    id: string;
    reportId: string;
    test: string;
    canonicalName: string;
    value: number;
    unit: string | null;
    date: string;
    sourceLab: string | null;
  }> | null>(null);
  const [searchNextCursor, setSearchNextCursor] = useState<string | null>(null);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [shareLinks, setShareLinks] = useState<
    Array<{
      id: string;
      reportId: string;
      recipientLabel: string;
      expiresAt: string;
      status: string;
      labSelection: string;
      revisionPolicy: string;
    }>
  >([]);
  const [deletePreview, setDeletePreview] = useState<{
    labs: number;
    corrections: number;
    activeShares: number;
    pendingMentions: number;
    confirmedMedicinesKept: number;
  } | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [dialogTab, setDialogTab] = useState("summary");
  const [paywall, setPaywall] = useState<GatedFeature | null>(null);
  const [plan, setPlan] = useState<string | null>(null);
  // Bounded list paging (F-SU-182): first page is 100 reports; the
  // badge/paywall use the server totalCount, not the loaded subset.
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [editingLabId, setEditingLabId] = useState<string | null>(null);
  const [sourceLabId, setSourceLabId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{ value: string; unit: string; testName: string }>({
    value: "",
    unit: "",
    testName: "",
  });
  const [correctionHistory, setCorrectionHistory] = useState<
    Array<{
      _id: string;
      state?: string;
      before: { value: number; unit?: string; test?: string };
      after: { value: number; unit?: string; test?: string };
    }>
  >([]);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState<"share" | "pdf" | "fhir" | null>(null);
  const openAbortRef = useRef<AbortController | null>(null);
  const openReqIdRef = useRef(0);
  // C03: one operation key per edit attempt on a row, kept across
  // network-failure retries so a lost response replays server-side
  // instead of duplicating correction history.
  const editOperationRef = useRef<{ labId: string; key: string } | null>(null);

  useEffect(() => {
    return () => {
      openAbortRef.current?.abort();
    };
  }, []);

  // C01: after a correction (or a version conflict), replace the whole
  // dialog projection from the server so sibling badges and derived
  // counts never stay stale behind a one-row local patch.
  const refetchSelectedReport = async () => {
    if (!selectedReport) return;
    const detail = await fetch(`/api/reports/${encodeURIComponent(selectedReport._id)}`)
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (detail?.report) {
      const fresh = detail.report as Report;
      setSelectedReport((prev) => (prev?._id === fresh._id ? fresh : prev));
    }
  };

  // Shared by the row Edit button and the C05 needs-review list:
  // prefill with the DISPLAYED form (corrected rows edit the
  // entered-unit form they are shown; untouched rows the printed
  // form) and load this row's correction history for revert.
  const openLabEditor = (lab: Lab) => {
    if (!selectedReport) return;
    setEditingLabId(lab._id);
    const correctedForm = correctedPrintedForm(lab);
    setEditDraft(
      (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected"
        ? correctedForm
          ? {
              value: String(correctedForm.value),
              unit: correctedForm.unit,
              testName: lab.test,
            }
          : { value: String(lab.value), unit: lab.unit ?? "", testName: lab.test }
        : {
            value: String(lab.original?.value ?? lab.value),
            unit: lab.original?.unit ?? lab.unit ?? "",
            testName: lab.test,
          },
    );
    setCorrectionHistory([]);
    void fetch(
      withSubjectParam(
        `/api/reports/${encodeURIComponent(selectedReport._id)}/labs/${encodeURIComponent(lab._id)}`,
      ),
    )
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (Array.isArray(data?.corrections)) setCorrectionHistory(data.corrections);
      })
      .catch(() => undefined);
  };

  async function revertCorrection(lab: Lab, correctionId: string) {
    if (!selectedReport || revertingId) return;
    setRevertingId(correctionId);
    try {
      const response = await fetch(
        withSubjectParam(
          `/api/reports/${encodeURIComponent(selectedReport._id)}/labs/${encodeURIComponent(lab._id)}/revert`,
        ),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            correctionId,
            operationKey: `op-${crypto.randomUUID()}`,
            expectedVersion: lab.__v,
          }),
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Revert could not be saved");
      toast.success("Correction reverted", {
        description: "The earlier value was restored as a new correction.",
      });
      setEditingLabId(null);
      void refetchSelectedReport();
    } catch (err) {
      toast.error("Revert could not be saved", {
        description: err instanceof Error ? err.message : undefined,
      });
      void refetchSelectedReport();
    } finally {
      setRevertingId(null);
    }
  }

  async function saveLabCorrection(lab: Lab) {
    if (!selectedReport) return;
    const value = Number(editDraft.value);
    if (!Number.isFinite(value)) {
      toast.error("Enter a number value");
      return;
    }
    setEditSaving(true);
    if (editOperationRef.current?.labId !== lab._id) {
      editOperationRef.current = { labId: lab._id, key: `op-${crypto.randomUUID()}` };
    }
    const operationKey = editOperationRef.current.key;
    try {
      const response = await fetch(
        withSubjectParam(
          `/api/reports/${encodeURIComponent(selectedReport._id)}/labs/${encodeURIComponent(lab._id)}`,
        ),
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          // Unit fallback must stay in the DISPLAYED (printed) unit, never
          // the stored normalized unit (mobile B5 class): erasing the unit
          // field re-sends the printed unit the value was typed against.
          body: JSON.stringify({
            value,
            unit:
              editDraft.unit.trim() ||
              ((lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected"
                ? // Displayed (entered) unit for corrected rows — the raw
                  // canonical unit here re-introduces the B5 conversion bug
                  // when the field is cleared (wave-3 web hazard).
                  (correctedPrintedForm(lab)?.unit ?? lab.unit)
                : (lab.original?.unit ?? lab.unit)) ||
              undefined,
            test: editDraft.testName.trim() || undefined,
            operationKey,
            expectedVersion: lab.__v,
          }),
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        // Definitive server answer: the next save is a new attempt.
        // A version conflict also reloads the current row values.
        editOperationRef.current = null;
        if (response.status === 409) void refetchSelectedReport();
        throw new Error(data.error || "Correction could not be saved");
      }
      editOperationRef.current = null;
      setSelectedReport((prev) =>
        prev
          ? {
              ...prev,
              labs: (prev.labs ?? []).map((l) =>
                l._id === lab._id
                  ? { ...data.lab, correctionCount: (l.correctionCount ?? 0) + 1 }
                  : l,
              ),
            }
          : prev,
      );
      setEditingLabId(null);
      void refetchSelectedReport();
      toast.success("Correction saved", {
        description: "The printed reference range was kept unchanged.",
      });
    } catch (err) {
      toast.error("Correction could not be saved", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setEditSaving(false);
    }
  }

  const openReport = async (report: Report, prefetched?: Report) => {
    openAbortRef.current?.abort();
    const controller = new AbortController();
    openAbortRef.current = controller;
    const reqId = ++openReqIdRef.current;
    // Deep-link path already fetched the full detail (10WH): reuse
    // it instead of issuing the identical GET a second time. The
    // fast path requires a full detail (labs array present — list
    // rows omit it) and passes the same staleness guard as the
    // fetch path below.
    const usePrefetched =
      !!prefetched &&
      String(prefetched._id) === String(report._id) &&
      Array.isArray(prefetched.labs);
    setSelectedReport(usePrefetched ? prefetched : report);
    setShareUrl("");
    setActionError("");
    setDialogTab("summary");
    setEditingLabId(null);
    setSourceLabId(null);
    setEditDraft({ value: "", unit: "", testName: "" });
    if (usePrefetched) {
      if (reqId === openReqIdRef.current) setSelectedReport(prefetched);
      return;
    }
    try {
      const response = await fetch(`/api/reports/${encodeURIComponent(report._id)}`, {
        signal: controller.signal,
      });
      if (reqId !== openReqIdRef.current) return;
      if (!response.ok) {
        setActionError("We couldn't load the full report details. Please try again.");
        return;
      }
      const data = await response.json();
      if (reqId !== openReqIdRef.current) return;
      if (data?.report) setSelectedReport(data.report);
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") return;
      if (reqId !== openReqIdRef.current) return;
      setActionError(
        "We couldn't load the full report details. Check your connection and try again.",
      );
    }
  };

  // T04 deep link: /dashboard/reports?report=<id>&lab=<id> opens the
  // report on the Labs tab with the source row located (trends point
  // → source navigation lands here).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const reportId = params.get("report") ?? "";
    const labId = params.get("lab") ?? "";
    if (!/^[0-9a-fA-F]{24}$/.test(reportId)) return;
    let cancelled = false;
    void (async () => {
      const detail = await fetch(`/api/reports/${encodeURIComponent(reportId)}`)
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null);
      if (cancelled || !detail?.report) return;
      await openReport(detail.report as Report, detail.report as Report);
      if (cancelled) return;
      setDialogTab("labs");
      if (/^[0-9a-fA-F]{24}$/.test(labId)) {
        setSourceLabId(labId);
        requestAnimationFrame(() => {
          document.getElementById(`lab-row-${labId}`)?.scrollIntoView({ block: "center" });
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // Runs once on mount; openReport identity is stable enough here.
  }, []);

  // S01: this report's live share links (management ids only — the
  // raw link is shown once at creation and never re-listed).
  const selectedReportId = selectedReport?._id;
  useEffect(() => {
    if (!selectedReportId) return;
    const controller = new AbortController();
    void fetch("/api/share", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (Array.isArray(data?.shares)) {
          setShareLinks(
            data.shares.filter((s: { reportId: string }) => s.reportId === selectedReportId),
          );
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [selectedReportId]);

  const revokeShareLink = async (id: string) => {
    const response = await fetch(`/api/share?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    }).catch(() => null);
    if (response?.ok) {
      setShareLinks((prev) => prev.map((s) => (s.id === id ? { ...s, status: "revoked" } : s)));
    }
  };

  const startDeleteReport = async () => {
    if (!selectedReport) return;
    setActionError("");
    const data = await fetch(
      `/api/reports/${encodeURIComponent(selectedReport._id)}/delete-preview`,
    )
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (data?.preview) {
      setDeletePreview(data.preview);
      setDeleteConfirmText("");
    } else {
      setActionError("Could not load the deletion preview. Please try again.");
    }
  };

  const confirmDeleteReport = async () => {
    if (!selectedReport || deleteConfirmText.trim() !== "DELETE" || deleteBusy) return;
    setDeleteBusy(true);
    setActionError("");
    try {
      const response = await fetch(`/api/reports/${encodeURIComponent(selectedReport._id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE" }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 207) {
        setActionError(
          "This report is hidden and deletion is incomplete — it will finish when you retry.",
        );
        return;
      }
      if (!response.ok) throw new Error(data.error || "Could not delete this report.");
      toast.success("Report deleted", {
        description: "The report and its generated records were removed.",
      });
      setDeletePreview(null);
      setSelectedReport(null);
      void fetchReports();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "Could not delete this report.");
    } finally {
      setDeleteBusy(false);
    }
  };

  // F04: universal search over lab results (metadata scope — test
  // names/aliases, laboratory, dates; document text not searched).
  const runSearch = async (reset: boolean) => {
    if (searchLoading) return;
    setSearchLoading(true);
    setSearchError("");
    try {
      const params = new URLSearchParams();
      const storedProfile = getStoredSubjectProfileId();
      if (storedProfile) params.set("profile", storedProfile);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      if (searchVerifiedOnly) params.set("verifiedOnly", "1");
      if (searchSharedOnly) params.set("sharedOnly", "1");
      if (!reset && searchNextCursor) params.set("cursor", searchNextCursor);
      const response = await fetch(`/api/search?${params.toString()}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Search could not be loaded.");
      const rows = Array.isArray(data.labs) ? data.labs : [];
      setSearchResults((prev) => (reset ? rows : [...(prev ?? []), ...rows]));
      setSearchNextCursor(data.nextCursor ?? null);
      setSearchHasMore(Boolean(data.hasMore));
      setSearchTotal(data.coverage?.totalMatches ?? rows.length);
    } catch (reason) {
      setSearchError(reason instanceof Error ? reason.message : "Search could not be loaded.");
    } finally {
      setSearchLoading(false);
    }
  };

  const createShare = async () => {
    if (!selectedReport || actionBusy) return;
    setActionBusy("share");
    setActionError("");
    try {
      const response = await fetch("/api/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportId: selectedReport._id, email: shareEmail, expiresInDays: 7 }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 402) {
        // The server is the enforcer; the card is the cosmetic gate (T6.2).
        // The card renders at page top, behind this dialog, so also set the
        // in-dialog error — without it a Share click appears to do nothing
        // (live-QA find 2026-12-29, F-SU-54).
        const feedback = paywallDialogFeedback("share");
        setPaywall(feedback.paywall);
        setActionError(feedback.actionError);
        return;
      }
      if (!response.ok || typeof data.url !== "string") {
        setActionError(data.error || "Share link could not be created");
        return;
      }
      setShareUrl(data.url);
    } catch {
      setActionError("Share link could not be created. Check your connection and try again.");
    } finally {
      setActionBusy(null);
    }
  };

  const downloadFhir = async () => {
    if (!selectedReport || actionBusy) return;
    setActionBusy("fhir");
    setActionError("");
    try {
      const response = await fetch(`/api/reports/${encodeURIComponent(selectedReport._id)}/fhir`);
      if (!response.ok) {
        setActionError("FHIR export could not be created");
        return;
      }
      const blob = new Blob([JSON.stringify(await response.json(), null, 2)], {
        type: "application/fhir+json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `mediclarity-${selectedReport._id}.fhir.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setActionError("FHIR export could not be created. Check your connection and try again.");
    } finally {
      setActionBusy(null);
    }
  };

  const downloadDoctorPacket = async () => {
    if (!selectedReport || actionBusy) return;
    setActionError("");
    setActionNotice("");
    if (plan === "free" && (totalCount ?? reports.length) >= 2) {
      // Same hidden-feedback flaw as Share (F-SU-54): the paywall card
      // renders behind this dialog, so mirror the message in-dialog.
      const feedback = paywallDialogFeedback("packet");
      setPaywall(feedback.paywall);
      setActionError(feedback.actionError);
      return;
    }
    setActionBusy("pdf");
    try {
      const { jsPDF } = await import("jspdf");
      const { buildDoctorPacket } = await import("@/lib/doctor-packet");
      // R04 containment: the packet defaults to the selected report
      // only. No automatic account-wide history fetch — trends, the
      // source list and the cover period scope to this report unless
      // a future inclusion screen explicitly selects more rows.
      const pdf = new jsPDF({ unit: "pt", format: "a4" });
      // Packet needs the FULL summary and labs; list rows carry only an excerpt,
      // so fetch the detail first if either has not landed yet.
      let fullReport: Report = selectedReport;
      if (!selectedReport.summary || !selectedReport.labs) {
        const detail = await fetch(`/api/reports/${encodeURIComponent(selectedReport._id)}`)
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null);
        if (detail?.report) {
          fullReport = detail.report as Report;
          setSelectedReport((cur) => (cur?._id === fullReport._id ? fullReport : cur));
        }
      }
      // R04 fail-safe: never build a "complete" packet from a list
      // excerpt or an upload date. Without the full lab rows, stop
      // with a retry path instead of substituting partial data.
      if (!Array.isArray(fullReport.labs)) {
        setActionError(
          "We couldn't load the full report for the packet. Check your connection and try again.",
        );
        return;
      }
      buildDoctorPacket(pdf, {
        createdAt: fullReport.createdAt,
        reportDay: fullReport.reportDate ?? null,
        summary: fullReport.summary ?? fullReport.summaryExcerpt ?? "",
        summaryDegraded: fullReport.summaryDegraded ?? false,
        summaryStale: fullReport.summaryStale ?? false,
        labs: (fullReport.labs ?? []).map((lab) => {
          const isCorrected = (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected";
          // Corrected rows display in the unit the correction was entered
          // in (printed form), with bounds in that same unit.
          const correctedForm = isCorrected ? correctedPrintedForm(lab) : null;
          const correctedBounds = isCorrected ? printedReferenceBounds(lab) : null;
          return {
            canonicalName: lab.canonicalName ?? null,
            loinc: lab.loinc ?? null,
            localCode: lab.localCode ?? null,
            ucumUnit: lab.ucumUnit ?? null,
            test: lab.test,
            value: correctedForm
              ? Number(correctedForm.value)
              : isCorrected
                ? lab.value
                : (lab.original?.value ?? lab.value),
            unit: correctedForm
              ? correctedForm.unit
              : isCorrected
                ? (lab.unit ?? null)
                : (lab.original?.unit ?? lab.unit ?? null),
            refMin: correctedBounds
              ? correctedBounds.min
              : isCorrected
                ? (lab.refMin ?? null)
                : (lab.original?.refMin ?? lab.refMin ?? null),
            refMax: correctedBounds
              ? correctedBounds.max
              : isCorrected
                ? (lab.refMax ?? null)
                : (lab.original?.refMax ?? lab.refMax ?? null),
            flag: lab.flag,
            labMarkedCritical: lab.labMarkedCritical ?? null,
            date: fullReport.reportDate ?? fullReport.createdAt,
            sourceLab: lab.sourceLab ?? null,
            source: lab.source ?? null,
          };
        }),
        history: [],
      });
      pdf.save(`mediclarity-doctor-packet-${selectedReport._id}.pdf`);
      // Success must be visible, not just a silent busy-reset (W10).
      setActionNotice("Doctor packet downloaded.");
    } catch {
      setActionError("Doctor packet PDF could not be generated. Please try again.");
    } finally {
      setActionBusy(null);
    }
  };

  // A rejected fetch must never strand the page on skeletons forever
  // (QA1 real-user pass): always settle loading, surface an error state.
  const fetchReports = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch(withSubjectParam("/api/reports/getReports?limit=100"), {
        method: "POST",
      });
      if (!res.ok) throw new Error(`getReports failed: ${res.status}`);
      const data = await res.json();
      setReports(data.reports || []);
      setTotalCount(
        typeof data.totalCount === "number" ? data.totalCount : (data.reports?.length ?? 0),
      );
      setNextCursor(data.nextCursor ?? null);
      setHasMore(!!data.hasMore);
      // Plan rides on the list response (one entitlements lookup);
      // this page previously fetched all of /api/user-data just for it.
      setPlan(data.plan ?? null);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  const loadMoreReports = useCallback(async () => {
    if (!hasMore || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetch(
        withSubjectParam(
          `/api/reports/getReports?limit=100&cursor=${encodeURIComponent(nextCursor)}`,
        ),
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`getReports failed: ${res.status}`);
      const data = await res.json();
      setReports((prev) => {
        const seen = new Set(prev.map((r) => r._id));
        return [...prev, ...(data.reports || []).filter((r: Report) => !seen.has(r._id))];
      });
      setNextCursor(data.nextCursor ?? null);
      setHasMore(!!data.hasMore);
    } catch {
      // Keep the loaded pages; the button stays for a retry.
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, nextCursor, loadingMore]);

  useEffect(() => {
    void fetchReports();
  }, [fetchReports]);

  return (
    <>
      <ScrollArea className="h-dvh w-full overflow-hidden">
        <div className="container mx-auto p-4">
          {paywall ? (
            <PaywallCard className="mb-6" feature={paywall} onDismiss={() => setPaywall(null)} />
          ) : null}
          <div className="flex items-center justify-between mb-8">
            <h1 className="text-3xl font-bold tracking-tight">Previous Reports</h1>
            <Badge variant="outline" className="px-3 py-1">
              {loading
                ? "…"
                : `${totalCount ?? reports.length} ${(totalCount ?? reports.length) === 1 ? "Report" : "Reports"}`}
            </Badge>
          </div>

          <section
            aria-label="Search all results"
            className="mb-6 rounded-2xl border border-brand-line bg-card p-4"
          >
            <h2 className="font-semibold">Search all your results</h2>
            <p className="mt-1 text-sm text-brand-muted">
              Search by test name (common names included), laboratory, or date. Document text itself
              is not searched yet.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Input
                aria-label="Search tests or laboratories"
                placeholder="e.g. thyroid, HbA1c, City Diagnostics"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void runSearch(true);
                }}
                className="w-full sm:w-80"
              />
              <Button disabled={searchLoading} onClick={() => void runSearch(true)}>
                {searchLoading ? "Searching…" : "Search"}
              </Button>
              <label className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={searchVerifiedOnly}
                  onChange={(event) => setSearchVerifiedOnly(event.target.checked)}
                  className="h-4 w-4 accent-teal-700"
                />
                Verified only
              </label>
              <label className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={searchSharedOnly}
                  onChange={(event) => setSearchSharedOnly(event.target.checked)}
                  className="h-4 w-4 accent-teal-700"
                />
                Shared reports only
              </label>
            </div>
            {searchError && (
              <p role="alert" className="mt-2 text-sm text-rose-700">
                {searchError}
              </p>
            )}
            {searchResults !== null && (
              <div className="mt-3">
                <p className="text-xs text-brand-muted">{searchTotal} matches</p>
                {searchResults.length === 0 ? (
                  <p className="mt-1 text-sm text-brand-muted">No results match that search.</p>
                ) : (
                  <ul className="mt-1 divide-y">
                    {searchResults.map((row) => (
                      <li key={row.id} className="py-2">
                        <a
                          href={`/dashboard/reports?report=${row.reportId}&lab=${row.id}`}
                          className="text-sm font-medium text-brand-teal hover:underline"
                        >
                          {row.canonicalName || row.test}: {row.value}
                          {row.unit ? ` ${row.unit}` : ""}
                        </a>
                        <span className="ml-2 text-xs text-brand-muted">
                          {new Date(row.date).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                            timeZone: "UTC",
                          })}
                          {row.sourceLab ? ` · ${row.sourceLab}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {searchHasMore && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    disabled={searchLoading}
                    onClick={() => void runSearch(false)}
                  >
                    Load more
                  </Button>
                )}
              </div>
            )}
          </section>

          {!loading && loadError ? (
            <div
              className="rounded-md border border-brand-line bg-card p-4 text-sm text-brand-muted"
              role="alert"
            >
              <p className="font-medium text-brand-text">We couldn&apos;t load your reports.</p>
              <p className="mt-1">
                This is a loading problem. Please check your connection and try again.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => void fetchReports()}
              >
                Try again
              </Button>
            </div>
          ) : loading ? (
            <div className="space-y-4">
              <ReportSkeleton />
              <ReportSkeleton />
              <ReportSkeleton />
            </div>
          ) : (
            <div className="space-y-4">
              {reports.map((report, index) => (
                <div
                  key={report._id}
                  role="button"
                  tabIndex={0}
                  className="cursor-pointer"
                  onClick={() => void openReport(report)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      void openReport(report);
                    }
                  }}
                >
                  <Card className="rounded-[24px] transition-all hover:shadow-md">
                    <CardHeader className="pb-2">
                      <CardTitle className="flex items-center text-lg">
                        <FileText className="mr-2 h-5 w-5 text-muted-foreground" />
                        Report {index + 1}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="pb-2">
                      <div className="text-sm text-muted-foreground line-clamp-2">
                        {report.summaryExcerpt ?? toPlainExcerpt(report.summary ?? "")}
                      </div>
                    </CardContent>
                    <CardFooter className="text-xs text-muted-foreground pt-0 flex items-center">
                      <CalendarIcon className="mr-1 h-3 w-3" />
                      {report.reportDate
                        ? // Calendar date, not an instant: pin UTC so west-of-UTC
                          // locales don't shift the printed day back one (Codex P2).
                          `Report date ${new Date(report.reportDate).toLocaleDateString(undefined, {
                            timeZone: "UTC",
                          })}`
                        : `Uploaded ${new Date(report.createdAt).toLocaleString()}`}
                    </CardFooter>
                  </Card>
                </div>
              ))}
              {reports.length === 0 && !loading && (
                <Card className="p-8 text-center">
                  <p className="text-muted-foreground mb-2">No reports found</p>
                  <p className="text-sm text-muted-foreground">
                    Upload your first report to get started
                  </p>
                  <Button asChild className="mt-4 bg-brand-teal hover:bg-brand-teal-deep">
                    <Link href="/dashboard/upload">Upload a report</Link>
                  </Button>
                </Card>
              )}
              {hasMore && (
                <div className="mt-6 text-center">
                  <Button
                    variant="outline"
                    onClick={() => void loadMoreReports()}
                    disabled={loadingMore}
                  >
                    {loadingMore
                      ? "Loading…"
                      : `Load older reports (${reports.length} of ${totalCount ?? reports.length} loaded)`}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </ScrollArea>
      <Dialog
        open={!!selectedReport}
        onOpenChange={(open) => {
          if (!open) {
            openAbortRef.current?.abort();
            setSelectedReport(null);
            setDialogTab("summary");
          }
        }}
      >
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-6xl flex-col overflow-hidden sm:max-w-6xl">
          <DialogHeader>
            <DialogTitle className="text-2xl font-bold mb-2">📝 Report Details</DialogTitle>
          </DialogHeader>
          {selectedReport && (
            <div
              key={selectedReport._id}
              className="flex min-h-0 flex-1 flex-col space-y-4 text-sm"
            >
              <a
                href={`/api/reports/${encodeURIComponent(selectedReport._id)}/file`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-teal hover:underline font-bold text-lg"
              >
                View Full Report Here
              </a>
              <CriticalValuesBanner items={selectedReport.criticalLabs ?? []} />
              {selectedReport.patientMismatch ? (
                <div
                  role="status"
                  className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
                >
                  This report appears to be for a different person — the name printed on it
                  doesn&apos;t match your profile name. Please check it isn&apos;t someone
                  else&apos;s report before sharing it.
                </div>
              ) : null}
              {selectedReport.sensitivityFlags && selectedReport.sensitivityFlags.length > 0 ? (
                <div
                  role="status"
                  className="rounded-md border border-brand-teal/30 bg-brand-mint px-4 py-3 text-sm text-brand-pine"
                >
                  Reference ranges can differ for{" "}
                  {selectedReport.sensitivityFlags
                    .map((f) => SENSITIVITY_LABELS[f] ?? f)
                    .join(", ")}
                  . The ranges shown here are exactly as printed on your report — discuss them with
                  your doctor in your full context.
                </div>
              ) : null}
              <Tabs
                value={dialogTab}
                onValueChange={setDialogTab}
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <TabsList className="grid w-full shrink-0 grid-cols-3">
                  <TabsTrigger value="summary" className="cursor-pointer">
                    Summary
                  </TabsTrigger>
                  <TabsTrigger value="labs" className="cursor-pointer">
                    Labs
                  </TabsTrigger>
                  <TabsTrigger value="visual" className="cursor-pointer">
                    3D Explain
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="summary" className="min-h-0 flex-1 overflow-y-auto pr-1">
                  {(selectedReport.labs ?? []).some(
                    (lab) => lab.confidence === "corrected" || (lab.correctionCount ?? 0) > 0,
                  ) && (
                    <p
                      role="status"
                      className="mb-3 border border-brand-line bg-muted px-3 py-2 text-xs text-brand-muted"
                    >
                      Summary reflects the original report text. Corrected values are marked below.
                    </p>
                  )}
                  {(selectedReport.labs ?? []).some((l) => l.valueGrounded === false) && (
                    <div
                      role="status"
                      className="mb-3 border border-brand-line bg-muted px-3 py-2 text-xs text-brand-muted"
                    >
                      <p className="font-semibold text-brand-pine">Needs review</p>
                      <p className="mt-0.5">
                        These values could not be verified against the printed report. Review each
                        one in the Labs tab — correct it, or leave it marked unverified.
                      </p>
                      <ul className="mt-1 space-y-0.5">
                        {(selectedReport.labs ?? [])
                          .filter((l) => l.valueGrounded === false)
                          .map((l) => (
                            <li key={l._id} className="flex items-center gap-2">
                              <span>
                                {l.test}: {String(l.original?.value ?? l.value)}
                                {l.unit ? ` ${l.unit}` : ""}
                              </span>
                              <button
                                type="button"
                                className="text-brand-teal hover:underline"
                                onClick={() => {
                                  setDialogTab("labs");
                                  openLabEditor(l);
                                }}
                              >
                                Review
                              </button>
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                  {selectedReport.summaryStale && (
                    <p
                      role="status"
                      className="mb-3 border border-brand-line bg-muted px-3 py-2 text-xs text-brand-muted"
                    >
                      This summary was written before the latest correction. The values in the Labs
                      tab are current.
                    </p>
                  )}
                  {selectedReport.summaryDegraded && (
                    <p
                      role="status"
                      className="mb-3 border border-brand-line bg-muted px-3 py-2 text-xs text-brand-muted"
                    >
                      Simplified summary: wording was generated automatically from your results
                      because the summary service was unavailable. Please discuss the results with
                      your doctor.
                    </p>
                  )}
                  <div className="text-sm leading-7 text-brand-pine">
                    <MarkdownLazy>
                      {stripTrailingSummaryDisclaimer(
                        selectedReport.summary ?? selectedReport.summaryExcerpt ?? "",
                      )}
                    </MarkdownLazy>
                  </div>
                  {selectedReport.education && selectedReport.education.length > 0 && (
                    <div className="mt-4 grid gap-2 md:grid-cols-3">
                      {selectedReport.education.map((card) => (
                        <div key={card._id} className="border p-3">
                          <p className="font-semibold">{card.title}</p>
                          <p className="mt-1 text-xs text-brand-muted">{card.summary}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </TabsContent>
                <TabsContent value="labs" className="min-h-0 flex-1 overflow-y-auto pr-1">
                  {!selectedReport.labs || selectedReport.labs.length === 0 ? (
                    <p className="border border-brand-line bg-card p-6 text-center text-sm text-brand-muted">
                      No structured lab rows were extracted from this report.
                    </p>
                  ) : (
                    <div className="overflow-auto border border-brand-line">
                      <table className="w-full text-left text-sm sm:min-w-[600px]">
                        <thead className="bg-muted text-xs uppercase text-brand-muted">
                          <tr>
                            <th className="px-2 py-2 sm:px-4">Test</th>
                            <th className="px-2 py-2 sm:px-4">Result</th>
                            <th className="px-2 py-2 sm:px-4">Reference</th>
                            <th className="hidden px-4 py-2 sm:table-cell">Status</th>
                            <th className="px-2 py-2 sm:px-4">Correct</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[...selectedReport.labs]
                            .sort((a, b) =>
                              (a.canonicalName || a.test).localeCompare(b.canonicalName || b.test),
                            )
                            .map((lab) => (
                              <tr
                                key={lab._id}
                                id={`lab-row-${lab._id}`}
                                className="border-t border-muted"
                              >
                                <td className="break-words px-2 py-2 font-medium sm:px-4">
                                  {lab.canonicalName || lab.test}
                                  <a
                                    href={`/dashboard/glossary?term=${encodeURIComponent(lab.canonicalName || lab.test)}`}
                                    className="mt-0.5 block text-[11px] font-normal text-brand-teal hover:underline"
                                  >
                                    What is this?
                                  </a>
                                </td>
                                <td className="px-2 py-2 sm:px-4">
                                  {/* span[role=button], not <button>: LabValue
                                    renders its own SI-toggle <button> inside,
                                    and button-in-button is invalid HTML that
                                    hydration rejects (QA1 rerun2 console). */}
                                  <span
                                    role="button"
                                    tabIndex={0}
                                    className="cursor-pointer text-left underline decoration-dotted underline-offset-2 hover:text-brand-teal"
                                    title="Show source in the report"
                                    onClick={() =>
                                      setSourceLabId((cur) => (cur === lab._id ? null : lab._id))
                                    }
                                    onKeyDown={(event) => {
                                      if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        setSourceLabId((cur) => (cur === lab._id ? null : lab._id));
                                      }
                                    }}
                                  >
                                    <LabValue
                                      value={displayValue(lab)}
                                      unit={lab.unit}
                                      original={lab.original}
                                      ucumUnit={lab.ucumUnit}
                                      canonicalValue={displayCanonicalValue(lab)}
                                      confidence={lab.confidence}
                                      correctionCount={lab.correctionCount}
                                      normalization={lab.normalization}
                                    />
                                  </span>
                                  {lab.confidence ? (
                                    <div className="mt-0.5 text-[10px] font-normal text-brand-muted">
                                      {lab.confidence === "text"
                                        ? "From PDF text"
                                        : lab.confidence === "corrected"
                                          ? "Corrected by you"
                                          : "Read from photo/scan — verify"}
                                    </div>
                                  ) : null}
                                  {lab.unitConflict ? (
                                    <div className="mt-0.5 text-[10px] font-normal text-amber-700">
                                      Units differ in this report — converted for trends
                                    </div>
                                  ) : null}
                                  {/* Status column is hidden below sm (390px
                                    dialog); keep the flag visible under the
                                    result so high/low is never lost there. */}
                                  <div
                                    className={`mt-0.5 text-[10px] font-semibold sm:hidden ${lab.flag === "normal" ? "text-brand-teal" : lab.flag === "unknown" ? "text-brand-muted" : "text-rose-700"}`}
                                  >
                                    {lab.flag}
                                    {lab.flagDiscrepancy ? (
                                      <span className="font-normal text-brand-muted">
                                        {" "}
                                        (lab printed: {lab.flagAsPrinted})
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td className="break-words px-2 py-2 font-mono text-xs text-brand-muted sm:px-4 sm:text-sm">
                                  {formatReferenceRange(
                                    lab.original &&
                                      !(
                                        (lab.correctionCount ?? 0) > 0 ||
                                        lab.confidence === "corrected"
                                      )
                                      ? {
                                          ...lab,
                                          refMin: lab.original.refMin ?? lab.refMin,
                                          refMax: lab.original.refMax ?? lab.refMax,
                                        }
                                      : (lab.correctionCount ?? 0) > 0 ||
                                          lab.confidence === "corrected"
                                        ? {
                                            ...lab,
                                            // Bounds follow the displayed (entered-unit)
                                            // corrected value, not canonical units.
                                            refMin: printedReferenceBounds(lab).min,
                                            refMax: printedReferenceBounds(lab).max,
                                          }
                                        : lab,
                                  )}
                                </td>
                                <td
                                  className={`hidden px-4 py-2 font-semibold sm:table-cell ${lab.flag === "normal" ? "text-brand-teal" : lab.flag === "unknown" ? "text-brand-muted" : "text-rose-700"}`}
                                >
                                  {lab.flag}
                                  {lab.flagDiscrepancy ? (
                                    <div className="text-[10px] font-normal text-brand-muted">
                                      lab printed: {lab.flagAsPrinted}
                                    </div>
                                  ) : null}
                                </td>
                                <td className="px-2 py-2 sm:px-4">
                                  {editingLabId === lab._id ? (
                                    <div className="flex flex-wrap items-center gap-1">
                                      <input
                                        aria-label="Corrected test name"
                                        className="w-32 rounded border border-input bg-transparent px-1 py-0.5"
                                        value={editDraft.testName}
                                        onChange={(e) =>
                                          setEditDraft({ ...editDraft, testName: e.target.value })
                                        }
                                      />
                                      <input
                                        aria-label="Corrected value"
                                        inputMode="decimal"
                                        className="w-16 rounded border border-input bg-transparent px-1 py-0.5 sm:w-20"
                                        value={editDraft.value}
                                        onChange={(e) =>
                                          setEditDraft({ ...editDraft, value: e.target.value })
                                        }
                                      />
                                      <input
                                        aria-label="Corrected unit"
                                        className="w-12 rounded border border-input bg-transparent px-1 py-0.5 sm:w-16"
                                        value={editDraft.unit}
                                        onChange={(e) =>
                                          setEditDraft({ ...editDraft, unit: e.target.value })
                                        }
                                      />
                                      <button
                                        type="button"
                                        disabled={editSaving}
                                        className="text-brand-teal hover:underline disabled:opacity-50"
                                        onClick={() => saveLabCorrection(lab)}
                                      >
                                        {editSaving ? "Saving…" : "Save"}
                                      </button>
                                      <button
                                        type="button"
                                        className="text-brand-muted hover:underline"
                                        onClick={() => setEditingLabId(null)}
                                      >
                                        Cancel
                                      </button>
                                      {correctionHistory.filter((c) => c.state !== "pending")
                                        .length > 0 && (
                                        <div className="mt-1 w-full space-y-0.5 text-[10px] text-brand-muted">
                                          {correctionHistory
                                            .filter((c) => c.state !== "pending")
                                            .map((c) => (
                                              <div key={c._id} className="flex items-center gap-2">
                                                <span>
                                                  {c.before.value}
                                                  {c.before.unit ? ` ${c.before.unit}` : ""}
                                                  {" → "}
                                                  {c.after.value}
                                                  {c.after.unit ? ` ${c.after.unit}` : ""}
                                                </span>
                                                <button
                                                  type="button"
                                                  disabled={!!revertingId}
                                                  onClick={() => void revertCorrection(lab, c._id)}
                                                  className="text-brand-teal hover:underline disabled:opacity-50"
                                                >
                                                  {revertingId === c._id ? "Reverting…" : "Revert"}
                                                </button>
                                              </div>
                                            ))}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        className="text-brand-teal hover:underline"
                                        onClick={() => openLabEditor(lab)}
                                      >
                                        Edit
                                      </button>
                                      {lab.correctionCount ? (
                                        <span className="text-[10px] font-normal text-brand-muted">
                                          edited ×{lab.correctionCount}
                                        </span>
                                      ) : null}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                      {sourceLabId && selectedReport.labs?.some((l) => l._id === sourceLabId) ? (
                        <SourcePanel
                          lab={selectedReport.labs!.find((l) => l._id === sourceLabId)!}
                          fileUrl={`/api/reports/${encodeURIComponent(selectedReport._id)}/file`}
                        />
                      ) : null}
                    </div>
                  )}
                  {(() => {
                    const derived = deriveValues(selectedReport.labs ?? []);
                    const available = derived.filter((item) => item.status === "ok");
                    if (available.length === 0) return null;
                    return (
                      <div className="mt-4 border border-brand-line bg-card p-4">
                        <p className="text-sm font-semibold text-brand-pine">
                          Calculated from this report
                        </p>
                        <p className="mt-1 text-xs text-brand-muted">
                          Arithmetic on the results above, not measured values and not a diagnosis.
                          Your lab may print some of these directly.
                        </p>
                        <ul className="mt-3 space-y-3">
                          {available.map((item) => (
                            <li key={item.id} className="text-sm">
                              <div className="flex flex-wrap items-baseline gap-2">
                                <span className="font-medium">{item.label}:</span>
                                <span className="font-mono">
                                  {formatConvertedValue(item.value)} {item.unit}
                                </span>
                              </div>
                              <div className="text-xs text-brand-muted">
                                {item.formula} · from{" "}
                                {item.inputs
                                  .map(
                                    (input) =>
                                      `${input.name} ${formatConvertedValue(input.value)} ${input.unit}`,
                                  )
                                  .join(", ")}{" "}
                                ·{" "}
                                <a
                                  className="underline"
                                  href={item.source.url}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  formula source
                                </a>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })()}
                </TabsContent>
                <TabsContent value="visual" className="min-h-0 flex-1 overflow-y-auto pr-1">
                  <ReportVisualize
                    reportId={selectedReport._id}
                    summary={selectedReport.summary ?? selectedReport.summaryExcerpt ?? ""}
                    labs={selectedReport.labs ?? []}
                  />
                </TabsContent>
              </Tabs>
              <AiDisclaimer variant="reports" className="font-semibold text-red-600" />
              <div className="-mx-6 -mb-6 space-y-2 border-t border-brand-line bg-card px-6 py-3 shadow-[0_-6px_16px_rgba(16,44,42,0.10)]">
                <div className="grid gap-2 md:grid-cols-[1fr_auto_auto_auto]">
                  <Input
                    aria-label="Doctor or family email for sharing"
                    value={shareEmail}
                    onChange={(event) => setShareEmail(event.target.value)}
                    placeholder="Doctor or family email (optional)"
                    type="email"
                  />
                  <Button variant="outline" onClick={createShare} disabled={Boolean(actionBusy)}>
                    <Share2 className="mr-2 h-4 w-4" />
                    {actionBusy === "share" ? "Creating…" : "Share 7 days"}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={downloadDoctorPacket}
                    disabled={Boolean(actionBusy)}
                  >
                    <Download className="mr-2 h-4 w-4" />
                    {actionBusy === "pdf" ? "Building…" : "Doctor PDF"}
                  </Button>
                  <Button variant="outline" onClick={downloadFhir} disabled={Boolean(actionBusy)}>
                    <Braces className="mr-2 h-4 w-4" />
                    {actionBusy === "fhir" ? "Exporting…" : "FHIR"}
                  </Button>
                </div>
                {shareUrl && (
                  <div className="flex items-center gap-2 border border-brand-mint bg-brand-mint p-3">
                    <code className="min-w-0 flex-1 truncate text-xs">{shareUrl}</code>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        navigator.clipboard
                          .writeText(shareUrl)
                          .then(() => toast.success("Share link copied"))
                          .catch(() => toast.error("Could not copy link"));
                      }}
                      aria-label="Copy share link"
                    >
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <a
                      className="text-xs font-semibold text-brand-teal"
                      href={`https://wa.me/?text=${encodeURIComponent(`Medical report: ${shareUrl}`)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      WhatsApp
                    </a>
                  </div>
                )}
                {actionError && (
                  <p className="border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                    {actionError}
                  </p>
                )}
                {actionNotice && (
                  <p className="border border-brand-line bg-brand-mint p-3 text-sm text-brand-pine">
                    {actionNotice}
                  </p>
                )}
                {shareLinks.length > 0 && (
                  <div className="space-y-1 border border-brand-line bg-card p-3 text-xs">
                    <p className="font-semibold">Share links for this report</p>
                    {shareLinks.map((link) => (
                      <div key={link.id} className="flex flex-wrap items-center gap-2">
                        <span>
                          {link.recipientLabel} · {link.labSelection} ·{" "}
                          {link.revisionPolicy === "pinned"
                            ? "pinned to this version"
                            : "follows corrections"}{" "}
                          · {link.status}
                        </span>
                        {link.status === "active" && (
                          <button
                            type="button"
                            className="font-semibold text-rose-700 underline"
                            onClick={() => void revokeShareLink(link.id)}
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {deletePreview ? (
                  <div
                    role="alert"
                    className="space-y-2 border border-rose-300 bg-rose-50 p-3 text-sm"
                  >
                    <p className="font-semibold text-rose-900">Delete this report permanently?</p>
                    <p className="text-rose-900">
                      Removes {deletePreview.labs} results, {deletePreview.corrections} corrections,{" "}
                      {deletePreview.activeShares} active share links and{" "}
                      {deletePreview.pendingMentions} unconfirmed medicine mentions.{" "}
                      {deletePreview.confirmedMedicinesKept} confirmed medicines stay on your list.
                      This cannot be undone.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label="Type DELETE to confirm"
                        value={deleteConfirmText}
                        onChange={(event) => setDeleteConfirmText(event.target.value)}
                        placeholder="Type DELETE"
                        className="w-40"
                      />
                      <Button
                        variant="outline"
                        className="border-rose-300 text-rose-700 hover:bg-rose-50"
                        disabled={deleteConfirmText.trim() !== "DELETE" || deleteBusy}
                        onClick={() => void confirmDeleteReport()}
                      >
                        {deleteBusy ? "Deleting…" : "Delete permanently"}
                      </Button>
                      <Button
                        variant="outline"
                        disabled={deleteBusy}
                        onClick={() => setDeletePreview(null)}
                      >
                        Keep report
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <Button
                      variant="outline"
                      className="border-rose-300 text-rose-700 hover:bg-rose-50"
                      onClick={() => void startDeleteReport()}
                    >
                      Delete report
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function ReportSkeleton() {
  return (
    <Card className="w-full rounded-[24px]">
      <CardHeader className="pb-2">
        <Skeleton className="h-6 w-40" />
      </CardHeader>
      <CardContent className="pb-2">
        <Skeleton className="h-4 w-full mb-2" />
        <Skeleton className="h-4 w-3/4" />
      </CardContent>
      <CardFooter className="pt-0">
        <Skeleton className="h-3 w-32" />
      </CardFooter>
    </Card>
  );
}
