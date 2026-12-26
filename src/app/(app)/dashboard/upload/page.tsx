"use client";
import { useState, ChangeEvent, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { Upload, File as FileIcon, CheckCircle, AlertCircle } from "lucide-react";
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
import { computeStitchLayout } from "@/lib/image-stitch";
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
  const router = useRouter();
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
  const translateRequestRef = useRef(0);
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
      if (!rect) return prepareImageForUpload(original);
      const canvas = document.createElement("canvas");
      canvas.width = rect.width;
      canvas.height = rect.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return prepareImageForUpload(original);
      ctx.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) return prepareImageForUpload(original);
      return prepareImageForUpload(new File([blob], "cropped-report.jpg", { type: "image/jpeg" }));
    } finally {
      bitmap.close();
    }
  }

  // Resumable chunked upload (Goal 5/7): session persists in
  // localStorage keyed by file fingerprint, so a refresh/flaky network
  // resumes from already-received chunks. Returns the session id to
  // ingest from, or null to fall back to the direct multipart upload.
  // Content-hash fingerprint of the ORIGINAL selection (F-SU-30):
  // metadata-only keys (name:size:mtime) can collide for different bytes
  // and leak filenames (often patient names) into localStorage forever.
  // SHA-256 of each original file's bytes identifies the content exactly
  // and contains no PHI. Falls back to metadata when WebCrypto is absent.
  async function contentFingerprint(originals: File[]): Promise<string> {
    try {
      const parts: string[] = [];
      for (const f of originals) {
        const digest = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
        parts.push(
          [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""),
        );
      }
      return parts.join("|");
    } catch {
      return originals.map((f) => `${f.name}:${f.size}:${f.lastModified}`).join("|");
    }
  }

  async function uploadViaChunks(
    prepared: File,
    onProgress: (pct: number) => void,
    fingerprintSource?: string,
  ): Promise<string | null> {
    try {
      // Fingerprint from the ORIGINAL selection (not the prepared file):
      // re-encoded files get a fresh lastModified, which would defeat
      // resume for exactly the large photos resumable upload exists for.
      const fingerprint =
        fingerprintSource ?? `${prepared.name}:${prepared.size}:${prepared.lastModified}`;
      const storageKey = `mediclarity-upload-session:${fingerprint}`;
      let sessionId = localStorage.getItem(storageKey);
      let chunkSize = 1024 * 1024;
      let chunkCount = Math.ceil(prepared.size / chunkSize);
      let received = new Set<number>();
      if (sessionId) {
        const statusRes = await fetch(`/api/uploads/sessions/${sessionId}`);
        if (statusRes.ok) {
          const status = await statusRes.json();
          received = new Set<number>(status.received ?? []);
          chunkCount = status.chunkCount;
          if (typeof status.chunkSize === "number" && status.chunkSize > 0) {
            chunkSize = status.chunkSize;
          }
        } else {
          sessionId = null;
          localStorage.removeItem(storageKey);
        }
      }
      if (!sessionId) {
        const createRes = await fetch("/api/uploads/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            filename: prepared.name,
            mimeType: prepared.type,
            size: prepared.size,
            chunkSize,
          }),
        });
        if (!createRes.ok) return null;
        const created = await createRes.json();
        sessionId = created.sessionId;
        chunkCount = created.chunkCount;
        chunkSize = created.chunkSize;
        localStorage.setItem(storageKey, sessionId!);
      }
      for (let i = 0; i < chunkCount; i += 1) {
        if (received.has(i)) continue;
        const slice = prepared.slice(i * chunkSize, Math.min((i + 1) * chunkSize, prepared.size));
        const putRes = await fetch(`/api/uploads/sessions/${sessionId}/chunks/${i}`, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream" },
          body: slice,
        });
        if (!putRes.ok) return null;
        received.add(i);
        onProgress(Math.round(((i + 1) / chunkCount) * 100));
      }
      const completeRes = await fetch(`/api/uploads/sessions/${sessionId}`, { method: "POST" });
      if (!completeRes.ok) return null;
      localStorage.removeItem(storageKey);
      return sessionId;
    } catch {
      return null;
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

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return;
    setFiles(Array.from(e.target.files));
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
    try {
      setUploading(true);
      setUploadStatus(null);
      setQuotaExhausted(false);

      const preparedFile =
        files.length > 1
          ? await stitchPhotos(files)
          : cropFrac
            ? await cropImageForUpload(files[0], cropFrac)
            : await prepareImageForUpload(files[0]);
      setStatusMessage("Uploading, reading, and structuring your report…");
      const sessionId = await uploadViaChunks(
        preparedFile,
        (pct) => setStatusMessage(`Uploading… ${pct}%`),
        await contentFingerprint(files),
      );
      let response: Response;
      if (sessionId) {
        response = await fetch("/api/reports/ingest", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            uploadSessionId: sessionId,
            ...(sourceLab.trim() ? { sourceLab: sourceLab.trim() } : {}),
            ...(sourceCountry.trim() ? { sourceCountry: sourceCountry.trim() } : {}),
            ...(reportDate ? { reportDate } : {}),
          }),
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
      if (data.duplicate) {
        setUploadStatus("success");
        toast.info("Already in your account", {
          description: "This exact file was uploaded before — no new copy was created.",
        });
        return;
      }
      if (!data.report?.fileUrl || !data.report?.summary || !data.report?.ocr) {
        throw new Error("The server returned an incomplete report");
      }

      setFileUrl(data.report.fileUrl);
      setOcrResult(data.report.ocr);
      setSummary(data.report.summary);
      setUploadStatus("success");
      toast.success("Report processed and saved", {
        description: `${data.labResultCount ?? 0} structured lab result${data.labResultCount === 1 ? "" : "s"} saved.`,
      });
    } catch (error) {
      console.error("Error uploading file:", error);
      setUploadStatus("error");

      if (limitHit) {
        toast.error("Free plan limit reached.", {
          description: "Upgrade to keep uploading reports.",
          action: {
            label: "Upgrade plan",
            onClick: () => router.push("/pricing"),
          },
          duration: 8000,
        });
      } else {
        toast.error("Upload failed", {
          description:
            error instanceof Error
              ? error.message
              : "There was an error uploading your report. Please try again.",
        });
      }
    } finally {
      setStatusMessage("");
      setUploading(false);
      setFiles([]);
    }
  };

  const handleLanguageChange = useCallback(
    async (value: string) => {
      const lang = value;
      setSelectedLang(lang);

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

        const data = await response.json();
        // Ignore stale responses when the user picked another language mid-flight.
        if (requestId !== translateRequestRef.current) return;
        if (response.ok) setTranslatedSummary(data.translatedText);
      } catch (error) {
        console.error("Translation error:", error);
      } finally {
        if (requestId === translateRequestRef.current) setTranslating(false);
      }
    },
    [summary],
  );

  useEffect(() => {
    if (summary && selectedLang === "en") {
      setTranslatedSummary(summary);
    } else if (summary && selectedLang !== "en") {
      handleLanguageChange(selectedLang);
    }
  }, [summary, selectedLang, handleLanguageChange]);

  return (
    <ScrollArea className="h-screen w-full overflow-hidden">
      <div className="container mx-auto p-4">
        <h1 className="mb-6 text-2xl font-bold">Upload Medical Reports</h1>
        <Card>
          <CardHeader>
            <CardTitle>Upload Report</CardTitle>
            <CardDescription>
              Upload your medical reports to organise your results and track values over time. For
              information only — not a diagnosis or medical advice.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-lg border-2 border-dashed border-brand-line p-6 text-center">
              <Input
                id="file-upload"
                type="file"
                multiple
                className="hidden"
                onChange={handleFileChange}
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
                value={sourceLab}
                onChange={(event) => setSourceLab(event.target.value)}
                maxLength={160}
                placeholder="Source lab (optional)"
                aria-label="Source lab"
              />
              <Input
                value={sourceCountry}
                onChange={(event) => setSourceCountry(event.target.value)}
                maxLength={80}
                placeholder="Country, e.g. India"
                aria-label="Source country"
              />
              <Input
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
              </div>
            )}
            {previewUrl && files.length === 1 && (
              <div className="space-y-2">
                <div
                  className="relative w-full touch-none overflow-hidden rounded-md border border-brand-line"
                  onPointerDown={(event) => {
                    cropStartRef.current = cropFractionsFromPointer(event);
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    const start = cropStartRef.current;
                    if (!start) return;
                    const now = cropFractionsFromPointer(event);
                    setCropDraftFrac(normalizeDrag(start.x, start.y, now.x, now.y));
                  }}
                  onPointerUp={() => {
                    cropStartRef.current = null;
                    const draft = cropDraftFrac;
                    setCropDraftFrac(null);
                    if (!draft) return;
                    setCropFrac(draft.width >= 0.02 && draft.height >= 0.02 ? draft : null);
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
                <p className="text-xs text-brand-pine">{statusMessage}</p>
              </div>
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
          <CardFooter>
            <Button
              onClick={handleUpload}
              disabled={files.length === 0 || uploading}
              className="w-full bg-brand-teal hover:bg-brand-teal"
            >
              {uploading ? statusMessage : "Upload Report"}
            </Button>
          </CardFooter>
          {summary && (
            <UploadResults
              summary={summary}
              translatedSummary={translatedSummary}
              selectedLang={selectedLang}
              translating={translating}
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
                <Link className="font-semibold text-brand-teal underline" href="/dashboard/upload">
                  Upload another report
                </Link>
              </div>
            </div>
          )}
        </Card>
      </div>
    </ScrollArea>
  );
}
