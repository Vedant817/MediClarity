"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import { uploadViaChunks } from "@/lib/resumable-upload";
import { Upload, File as FileIcon, CheckCircle, AlertCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { ScrollArea } from "@/components/ui/scroll-area";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";
import { PHOTO_TIPS } from "@/lib/onboarding";
import { computeStitchLayout, MAX_STITCH_IMAGES } from "@/lib/image-stitch";
import { clampCropRect, normalizeDrag, type CropRect } from "@/lib/image-crop";

const UploadResults = dynamic(() => import("@/components/UploadResults"), {
  ssr: false,
  loading: () => (
    <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading results">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  ),
});

export default function UploadReportPage() {
  const [files, setFiles] = useState<File[]>([]);
  const [fileUrl, setFileUrl] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [ocrResult, setOcrResult] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [selectedLang, setSelectedLang] = useState("en");
  const [translatedSummary, setTranslatedSummary] = useState("");
  const [translating, setTranslating] = useState(false);
  const [translationError, setTranslationError] = useState("");
  const translateRequestRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);

  // No uploads-session cancel endpoint exists (sessions/[id] is GET/POST
  // only), so Cancel aborts the in-flight requests client-side; a request
  // the server already received may still finish there.
  function handleCancelUpload() {
    uploadAbortRef.current?.abort();
  }

  useEffect(() => () => uploadAbortRef.current?.abort(), []);
  const [sourceLab, setSourceLab] = useState("");
  const [sourceCountry, setSourceCountry] = useState("");
  const [reportDate, setReportDate] = useState("");
  const [quotaExhausted, setQuotaExhausted] = useState(false);
  // Manual crop (ADR-0023 item 5 shipped slice): fraction-based rect
  // (0..1 of width/height) so EXIF orientation cannot skew mapping
  // between the preview <img> and the oriented bitmap at upload.
  const [previewUrl, setPreviewUrl] = useState("");
  const [cropFrac, setCropFrac] = useState<CropRect | null>(null);
  const [cropDraftFrac, setCropDraftFrac] = useState<CropRect | null>(null);
  const cropDraftRef = useRef<CropRect | null>(null);
  const cropStartRef = useRef<{ x: number; y: number } | null>(null);
  const activeCropFrac = cropDraftFrac ?? cropFrac;

  useEffect(() => {
    setCropFrac(null);
    setCropDraftFrac(null);
    cropStartRef.current = null;
    if (files.length !== 1 || !files[0].type.startsWith("image/")) {
      setPreviewUrl("");
      return;
    }
    const url = URL.createObjectURL(files[0]);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [files]);

  function cropFractionsFromPointer(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  }

  // Client-side prep (Goal 5/7): bake EXIF orientation and downscale
  // huge phone photos before the 15 MB server cap. Perspective/crop
  // correction is deferred (ADR-0023) - the server OCR path handles
  // skew as measured in MediClarity-IN. Any failure falls back to the
  // original file (server still validates + strips metadata).
  async function prepareImageForUpload(original: File): Promise<File> {
    if (!original.type.startsWith("image/") || typeof createImageBitmap !== "function") {
      return original;
    }
    try {
      const bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
      const maxDim = 2400;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      if (scale >= 1 && original.size <= 8 * 1024 * 1024) {
        bitmap.close();
        return original;
      }
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        bitmap.close();
        return original;
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) return original;
      const name = original.name.replace(/\.(heic|heif|png|webp)$/i, ".jpg");
      return new File([blob], name || "report.jpg", { type: "image/jpeg" });
    } catch {
      return original;
    }
  }

  // Crop one photo to the user's selection, then run the normal
  // prepare path (downscale cap) on the cropped file. Decode failure
  // throws the HEIC remedy (same language as the stitch path) rather
  // than silently uploading the full frame the user cropped away.
  async function cropImageForUpload(original: File, frac: CropRect): Promise<File> {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
    } catch {
      throw new Error(
        "This photo could not be read in this browser (iPhone HEIC photos often need conversion). Please convert it to JPG/PNG, or upload the full photo without cropping.",
      );
    }
    try {
      const rect = clampCropRect(
        {
          x: frac.x * bitmap.width,
          y: frac.y * bitmap.height,
          width: frac.width * bitmap.width,
          height: frac.height * bitmap.height,
        },
        bitmap.width,
        bitmap.height,
      );
      if (!rect) throw new Error("Could not apply the crop. Try a larger area or a smaller image.");
      const canvas = document.createElement("canvas");
      canvas.width = rect.width;
      canvas.height = rect.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not apply the crop. Try a larger area or a smaller image.");
      ctx.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) throw new Error("Could not apply the crop. Try a larger area or a smaller image.");
      return prepareImageForUpload(new File([blob], "cropped-report.jpg", { type: "image/jpeg" }));
    } finally {
      bitmap.close();
    }
  }

  // Multi-photo stitch (Goal 5/7): stack several page photos into one
  // image so a multi-page report photographed page-by-page uploads as
  // a single report. PDFs already carry their pages server-side.
  async function stitchPhotos(selected: File[]): Promise<File> {
    if (!selected.every((f) => f.type.startsWith("image/"))) {
      throw new Error(
        "Stitching works for photos — upload PDFs one at a time (multi-page PDFs are read in full).",
      );
    }
    let bitmaps: ImageBitmap[];
    try {
      bitmaps = await Promise.all(
        selected.map((f) => createImageBitmap(f, { imageOrientation: "from-image" })),
      );
    } catch {
      // Same remedy language as the single-photo HEIC path (server-side
      // coded HEIC_DECODE_UNAVAILABLE): never surface a raw decode error.
      throw new Error(
        "One of these photos could not be read in this browser (iPhone HEIC photos often need conversion). Please convert it to JPG/PNG, or upload the photos one at a time.",
      );
    }
    try {
      const layout = computeStitchLayout(
        bitmaps.map((b) => ({ width: b.width, height: b.height })),
      );
      const canvas = document.createElement("canvas");
      canvas.width = layout.width;
      canvas.height = layout.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not prepare the stitched image");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      bitmaps.forEach((bitmap, i) => {
        const p = layout.placements[i];
        ctx.drawImage(bitmap, p.x, p.y, p.w, p.h);
      });
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) throw new Error("Could not prepare the stitched image");
      return new File([blob], "stitched-report.jpg", { type: "image/jpeg" });
    } finally {
      bitmaps.forEach((b) => b.close());
    }
  }

  const selectFiles = (selection: FileList) => {
    if (uploading || !selection.length) return;
    if (selection.length > MAX_STITCH_IMAGES) {
      toast.error(`Choose up to ${MAX_STITCH_IMAGES} photos of one report.`);
      return;
    }
    const next = Array.from(selection);
    if (
      next.some(
        (file) =>
          ![
            "application/pdf",
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/heic",
            "image/heif",
          ].includes(file.type),
      )
    ) {
      toast.error("Choose a PDF, JPEG, PNG, WebP, HEIC or HEIF file.");
      return;
    }
    if (next.length > 1 && next.some((file) => file.type === "application/pdf")) {
      toast.error("Upload one PDF at a time, or choose photos of one report.");
      return;
    }
    if (next.some((file) => file.size === 0)) {
      toast.error("This file is empty. Choose a valid PDF or photo.");
      return;
    }
    if (next.some((file) => file.size > 15 * 1024 * 1024)) {
      toast.error("Choose a file up to 15 MB.");
      return;
    }
    setFiles(next);
    setFileUrl("");
    setUploadStatus(null);
    setOcrResult(null);
    setSummary(null);
    setTranslatedSummary("");
    setTranslating(false);
    translateRequestRef.current += 1;
    setQuotaExhausted(false);
  };

  const handleUpload = async () => {
    if (files.length === 0) {
      toast.error("No file selected", {
        description: "Please select a file to upload.",
      });
      return;
    }

    let limitHit = false;
    let session: Awaited<ReturnType<typeof uploadViaChunks>> = null;
    const controller = new AbortController();
    const { signal } = controller;
    uploadAbortRef.current = controller;
    const throwIfAborted = () => {
      if (signal.aborted) throw new DOMException("Upload cancelled", "AbortError");
    };
    try {
      setUploading(true);
      setStatusMessage("Preparing your file…");
      setUploadStatus(null);
      setQuotaExhausted(false);

      const preparedFile =
        files.length > 1
          ? await stitchPhotos(files)
          : cropFrac
            ? await cropImageForUpload(files[0], cropFrac)
            : await prepareImageForUpload(files[0]);
      throwIfAborted();
      setStatusMessage("Uploading your report…");
      session = await uploadViaChunks(
        preparedFile,
        (pct) => {
          if (signal.aborted) return;
          // Bytes are sent at 100% — from there the wait is server-side
          // processing (session assembly, then ingest), not uploading.
          setStatusMessage(
            pct >= 100 ? "Processing… reading and structuring your report…" : `Uploading… ${pct}%`,
          );
        },
        signal,
      );
      throwIfAborted();
      setStatusMessage("Processing… reading and structuring your report…");
      let response: Response;
      if (session) {
        response = await fetch("/api/reports/ingest", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            uploadSessionId: session.id,
            ...(sourceLab.trim() ? { sourceLab: sourceLab.trim() } : {}),
            ...(sourceCountry.trim() ? { sourceCountry: sourceCountry.trim() } : {}),
            ...(reportDate ? { reportDate } : {}),
          }),
          signal,
        });
      } else {
        const formData = new FormData();
        formData.append("file", preparedFile);
        if (sourceLab.trim()) formData.append("sourceLab", sourceLab.trim());
        if (sourceCountry.trim()) formData.append("sourceCountry", sourceCountry.trim());
        if (reportDate) formData.append("reportDate", reportDate);
        response = await fetch("/api/reports/ingest", {
          method: "POST",
          body: formData,
          signal,
        });
      }

      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        if (response.status === 402) {
          setQuotaExhausted(true);
          limitHit = true;
          throw new Error("Free plan limit reached.");
        }
        throw new Error(failure.error || "Report processing failed");
      }

      const data = await response.json();
      throwIfAborted();
      if (data.duplicate) {
        session?.acknowledge();
        setFiles([]);
        setUploadStatus("success");
        toast.info("Already in your account", {
          description: "This exact file was uploaded before — no new copy was created.",
        });
        return;
      }
      if (!data.report?.fileUrl || !data.report?.summary || !data.report?.ocr) {
        throw new Error("The server returned an incomplete report");
      }

      session?.acknowledge();
      setFiles([]);
      setFileUrl(data.report.fileUrl);
      setOcrResult(data.report.ocr);
      setSummary(data.report.summary);
      setUploadStatus("success");
      toast.success("Report processed and saved", {
        description: [
          data.report?.extractionOutcome === "partial"
            ? `${data.labResultCount ?? 0} structured lab results saved. Some rows could not be read cleanly — review them in the report.`
            : `${data.labResultCount ?? 0} structured lab result${data.labResultCount === 1 ? "" : "s"} saved.`,
          data.report?.retentionWarning ?? "",
        ]
          .filter(Boolean)
          .join(" "),
      });
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        // Cancel after the chunks finished (during ingest) never reaches
        // uploadViaChunks' abort path, so drop the resume key here too:
        // the next attempt for this file must start a fresh session
        // instead of resuming one the server may have consumed.
        session?.acknowledge();
        setUploadStatus("cancelled");
        setStatusMessage(
          "Upload cancelled. If the server had already received your report, it may still finish — check your reports list.",
        );
        return;
      }
      setUploadStatus("error");

      if (limitHit) {
        // The quota alert above the footer carries the single Upgrade CTA;
        // the toast stays action-free so "Upgrade plan" appears only once.
        toast.error("Free plan limit reached.", {
          description: "Upgrade to keep uploading reports.",
          duration: 8000,
        });
      } else {
        setStatusMessage(
          error instanceof Error && !(error instanceof TypeError)
            ? error.message
            : "We couldn't confirm the upload. Check your connection and try again.",
        );
      }
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setUploading(false);
    }
  };

  const handleLanguageChange = useCallback(
    async (value: string) => {
      const previousLang = selectedLang;
      const lang = value;
      setSelectedLang(lang);
      setTranslationError("");

      if (!summary) return;
      // English is the source language: show it instantly without a model call.
      if (lang === "en") {
        translateRequestRef.current += 1;
        setTranslating(false);
        setTranslatedSummary(summary);
        return;
      }

      const requestId = ++translateRequestRef.current;
      setTranslating(true);
      try {
        const response = await fetch("/api/translate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: summary, targetLang: lang }),
        });

        const data = (await response.json().catch(() => ({}))) as {
          translatedText?: string;
          error?: string;
        };
        // Ignore stale responses when the user picked another language mid-flight.
        if (requestId !== translateRequestRef.current) return;
        if (!response.ok || typeof data.translatedText !== "string") {
          setSelectedLang(previousLang);
          setTranslationError(
            data.error || "Translation failed — showing the previous language instead.",
          );
          return;
        }
        setTranslatedSummary(data.translatedText);
      } catch {
        if (requestId === translateRequestRef.current) {
          setSelectedLang(previousLang);
          setTranslationError(
            "Translation could not reach the server. Check your connection and retry.",
          );
        }
      } finally {
        if (requestId === translateRequestRef.current) setTranslating(false);
      }
    },
    [selectedLang, summary],
  );

  useEffect(() => {
    if (summary && selectedLang === "en") {
      setTranslatedSummary(summary);
    } else if (summary && selectedLang !== "en") {
      void handleLanguageChange(selectedLang);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary]);

  return (
    <ScrollArea className="h-[calc(100dvh-3.5rem)] w-full overflow-hidden md:h-dvh">
      <div className="container mx-auto p-4">
        <h1 className="mb-6 text-2xl font-bold">Upload Medical Reports</h1>
        <Card className="rounded-[28px]">
          <CardHeader>
            <CardTitle>Upload Report</CardTitle>
            <CardDescription>
              Upload your medical reports to organise your results and track values over time. For
              information only — not a diagnosis or medical advice.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div
              className="rounded-[28px] border-2 border-dashed border-brand-line p-6 text-center focus-within:ring-2 focus-within:ring-brand-teal"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                selectFiles(event.dataTransfer.files);
              }}
            >
              <Input
                id="file-upload"
                type="file"
                multiple
                className="sr-only"
                disabled={uploading}
                onChange={(event) => {
                  if (event.target.files) selectFiles(event.target.files);
                  event.target.value = "";
                }}
                accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"
              />
              <label htmlFor="file-upload" className="cursor-pointer">
                <div className="flex flex-col items-center justify-center space-y-2">
                  <Upload className="h-10 w-10 text-brand-muted" />
                  <p className="text-sm font-medium">Drag and drop or click to upload</p>
                  <p className="text-xs text-brand-muted">
                    Support for images and PDF files. Pick several photos of one report and
                    we&apos;ll stitch them into a single upload.
                  </p>
                  {/* Limits mirror the server caps (MAX_REPORT_BYTES and
                      allowedMimeTypes in src/lib/upload-security.ts). */}
                  <p className="text-xs font-medium text-brand-pine">
                    PDF, JPEG, PNG, WebP, HEIC or HEIF — up to 15 MB per file
                  </p>
                </div>
              </label>
              <ul className="mt-4 space-y-1 text-left text-xs text-brand-muted">
                {PHOTO_TIPS.map((tip) => (
                  <li key={tip}>- {tip}</li>
                ))}
              </ul>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <Input
                disabled={uploading}
                value={sourceLab}
                onChange={(event) => setSourceLab(event.target.value)}
                maxLength={160}
                placeholder="Source lab (optional)"
                aria-label="Source lab"
              />
              <Input
                disabled={uploading}
                value={sourceCountry}
                onChange={(event) => setSourceCountry(event.target.value)}
                maxLength={80}
                placeholder="Country, e.g. India"
                aria-label="Source country"
              />
              <Input
                disabled={uploading}
                value={reportDate}
                onChange={(event) => setReportDate(event.target.value)}
                type="date"
                aria-label="Report date"
              />
            </div>
            <p className="text-xs text-brand-muted">
              Source metadata keeps results from different labs and countries traceable. Printed
              reference ranges remain authoritative.
            </p>

            {files.length > 0 && (
              <div className="flex items-center space-x-2 rounded-md bg-brand-paper p-3">
                <FileIcon className="h-5 w-5 text-brand-teal" />
                <span className="flex-1 truncate text-sm">
                  {files.length === 1
                    ? files[0].name
                    : `${files.length} photos — will be stitched into one report`}
                </span>
                {uploadStatus === "success" && <CheckCircle className="h-5 w-5 text-green-500" />}
                {uploadStatus === "error" && <AlertCircle className="h-5 w-5 text-red-500" />}
                <button
                  type="button"
                  disabled={uploading}
                  aria-label="Remove selected file"
                  onClick={() => {
                    setFiles([]);
                    setUploadStatus(null);
                    setStatusMessage("");
                    setQuotaExhausted(false);
                  }}
                  className="rounded p-1 text-brand-muted hover:bg-brand-line/40 hover:text-brand-pine disabled:opacity-50"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}
            {previewUrl && files.length === 1 && (
              <div className="space-y-2">
                <div
                  className="relative w-full touch-none overflow-hidden rounded-md border border-brand-line"
                  onPointerDown={(event) => {
                    if (uploading) return;
                    cropStartRef.current = cropFractionsFromPointer(event);
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    const start = cropStartRef.current;
                    if (!start) return;
                    const now = cropFractionsFromPointer(event);
                    const next = normalizeDrag(start.x, start.y, now.x, now.y);
                    cropDraftRef.current = next;
                    setCropDraftFrac(next);
                  }}
                  onLostPointerCapture={() => {
                    cropStartRef.current = null;
                    cropDraftRef.current = null;
                    setCropDraftFrac(null);
                  }}
                  onPointerCancel={() => {
                    cropStartRef.current = null;
                    cropDraftRef.current = null;
                    setCropDraftFrac(null);
                  }}
                  onPointerUp={() => {
                    cropStartRef.current = null;
                    const draft = cropDraftRef.current;
                    cropDraftRef.current = null;
                    setCropDraftFrac(null);
                    if (!draft) return;
                    if (draft.width >= 0.02 && draft.height >= 0.02) setCropFrac(draft);
                  }}
                >
                  <img
                    src={previewUrl}
                    alt="Report photo preview — drag on the photo to crop"
                    className="block h-auto w-full select-none"
                    draggable={false}
                  />
                  {activeCropFrac && (
                    <div
                      data-testid="crop-box"
                      className="pointer-events-none absolute border-2 border-brand-teal shadow-[0_0_0_9999px_rgba(16,44,42,0.45)]"
                      style={{
                        left: `${activeCropFrac.x * 100}%`,
                        top: `${activeCropFrac.y * 100}%`,
                        width: `${activeCropFrac.width * 100}%`,
                        height: `${activeCropFrac.height * 100}%`,
                      }}
                    />
                  )}
                </div>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs text-brand-muted">
                    {cropFrac
                      ? "Crop applied — only the selected region uploads."
                      : "Drag on the photo to crop out edges or shadows. Only the selected region uploads."}
                  </p>
                  {cropFrac && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={uploading}
                      onClick={() => setCropFrac(null)}
                    >
                      Reset crop
                    </Button>
                  )}
                </div>
              </div>
            )}
            {uploading && (
              <div className="flex items-center gap-3 rounded-md border border-brand-mint bg-brand-mint p-3">
                <span
                  className="h-3 w-3 animate-pulse rounded-full bg-brand-teal"
                  aria-hidden="true"
                />
                <p role="status" className="flex-1 text-xs text-brand-pine">
                  {statusMessage}
                </p>
                <Button type="button" variant="outline" size="sm" onClick={handleCancelUpload}>
                  Cancel upload
                </Button>
              </div>
            )}
            {uploadStatus === "cancelled" && !uploading && (
              <p
                role="status"
                className="rounded-md border border-brand-line bg-brand-paper px-4 py-3 text-sm text-brand-pine"
              >
                {statusMessage}
              </p>
            )}
            {uploadStatus === "error" && !quotaExhausted && (
              <p
                role="alert"
                className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-950"
              >
                {statusMessage}
              </p>
            )}
            {quotaExhausted && (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-950"
                role="alert"
              >
                <span>
                  <strong>You have used all free report uploads</strong> for this month. Upgrade to
                  keep uploading.
                </span>
                <Button asChild className="bg-rose-600 font-semibold text-white hover:bg-rose-700">
                  <Link href="/pricing">Upgrade plan</Link>
                </Button>
              </div>
            )}
            {fileUrl && (
              <div className="space-y-2 rounded-md bg-green-50 p-3">
                <p className="text-sm font-medium text-green-800">Upload successful!</p>
              </div>
            )}
          </CardContent>
          {/* A quota (402) rejection cannot succeed on retry — the quota
              alert above carries the single Upgrade CTA, so no footer
              Retry is shown for it. Retry remains for other errors. */}
          {!quotaExhausted && (
            <CardFooter>
              <Button
                onClick={handleUpload}
                disabled={files.length === 0 || uploading}
                className="w-full bg-brand-teal hover:bg-brand-teal"
              >
                {uploading
                  ? statusMessage
                  : uploadStatus === "error"
                    ? "Retry upload"
                    : "Upload Report"}
              </Button>
            </CardFooter>
          )}
          {summary && (
            <UploadResults
              summary={summary}
              translatedSummary={translatedSummary}
              selectedLang={selectedLang}
              translating={translating}
              translationError={translationError}
              onLanguageChange={(value) => void handleLanguageChange(value)}
              ocrResult={ocrResult}
            />
          )}
          {summary && (
            <div className="border-t p-4 text-sm">
              <p className="font-medium text-brand-pine">
                Have an older report for the same tests?
              </p>
              <p className="mt-1 text-brand-muted">
                Add it and the Lab trends page shows the change since your last test.
              </p>
              <div className="mt-2 flex flex-wrap gap-3">
                <Link className="font-semibold text-brand-teal underline" href="/dashboard/trends">
                  Open lab trends
                </Link>
                <button
                  type="button"
                  className="font-semibold text-brand-teal underline"
                  onClick={() => {
                    setFiles([]);
                    setSummary("");
                    setTranslatedSummary("");
                    setTranslationError("");
                    setSelectedLang("en");
                    setOcrResult(null);
                    setFileUrl("");
                    setUploadStatus("idle");
                    setStatusMessage("");
                    setCropFrac(null);
                    cropDraftRef.current = null;
                  }}
                >
                  Upload another report
                </button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </ScrollArea>
  );
}
