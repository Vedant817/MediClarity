"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Mesh, type Group } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import manifest from "../../../public/models/manifest.json";
import { BookOpen, FileText } from "lucide-react";
import CaptionBlock from "./CaptionBlock";
import OrganRedFlags from "./OrganRedFlags";
import { ATLAS_SOURCE } from "@/lib/anatomy/registry";
import AnatomyStage from "./AnatomyStage";
import {
  ORGAN_DISPLAY_NAMES,
  VISUALIZATION_COPY,
  type OrganModelEntry,
  type VisualizationSuggestion,
} from "@/lib/anatomy/types";
import {
  buildDoctorQuestions,
  getOrganSummary,
  matchDrivingLabs,
  printedRange,
  type DrivingLab,
} from "@/lib/anatomy/highlight-info";
import { reportPart, type AnatomyPart } from "@/lib/anatomy/parts";
import { shouldRenderMesh } from "@/lib/anatomy/viewer";
import LabValue from "@/components/LabValue";

export type OrganCompareProps = {
  entry: OrganModelEntry;
  suggestion: VisualizationSuggestion;
  caption: string;
  labs?: DrivingLab[];
  manual?: boolean;
  allowTranslate?: boolean;
  allowReview?: boolean;
};

export default function OrganCompare({
  entry,
  suggestion,
  caption,
  labs = [],
  manual = false,
  allowTranslate = false,
  allowReview = false,
}: OrganCompareProps) {
  const { organId } = entry;
  const atlas = entry.license === "CC-BY-SA 4.0";
  // The picker (ReportVisualize) is taxonomy-driven, so right-kidney appears
  // automatically. Its local-review file picker is not license-driven like
  // the CC-BY-SA atlas models: right-kidney is a pending HRA CC-BY file.
  const localReview = atlas || organId === "right-kidney";
  const name = ORGAN_DISPLAY_NAMES[organId];
  const wrongSide = !manual && organId === "kidney" && suggestion.laterality === "right";
  const [scene, setScene] = useState<Group>();
  const [fileState, setFileState] = useState<"idle" | "reading" | "invalid">("idle");
  const reviewScene = allowReview && localReview ? scene : undefined;
  const available = (shouldRenderMesh(entry) || !!reviewScene) && !wrongSide;
  const linked =
    available && !manual && suggestion.organId === organId ? reportPart(suggestion) : undefined;
  const [selected, setSelected] = useState<AnatomyPart | undefined>(linked);
  useEffect(
    () => () => {
      scene?.traverse((node) => {
        if (node instanceof Mesh) {
          node.geometry.dispose();
          node.material.dispose();
        }
      });
    },
    [scene],
  );

  async function openReview(file: File) {
    setFileState("reading");
    try {
      const row = manifest[organId];
      // The right-kidney HRA file is 1,383,740 bytes; the atlas cap stays
      // 500 KiB for the adapted files. The SHA-256 pin still decides.
      const maxReviewBytes = organId === "right-kidney" ? 2 * 1024 * 1024 : 500 * 1024;
      if (!allowReview || !localReview || !("sha256" in row) || file.size > maxReviewBytes)
        throw new Error();
      const bytes = await file.arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if (Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") !== row.sha256)
        throw new Error();
      // Only the pinned self-contained file reaches the parser. No object URL or network loader.
      const parsed = await new GLTFLoader().parseAsync(bytes, "");
      setScene(parsed.scene);
      setSelected(!manual && suggestion.organId === organId ? reportPart(suggestion) : undefined);
      setFileState("idle");
    } catch {
      setFileState("invalid");
    }
  }

  const hasReportEvidence = !manual && suggestion.evidence.length > 0;
  const drivingLabs = manual ? [] : matchDrivingLabs(labs, suggestion.evidence);
  const doctorQuestions = buildDoctorQuestions(linked?.label ?? name, drivingLabs);
  return (
    <div className="min-w-0 space-y-4">
      <header>
        <h3 className="text-xl font-semibold tracking-tight text-brand-pine">{name}</h3>
        <p className="mt-1 text-sm text-brand-ink-soft">{getOrganSummary(organId)}</p>
        <p className="mt-1 text-xs font-medium text-brand-muted">
          {VISUALIZATION_COPY.disclaimer} This model does not show your own anatomy or damage.
        </p>
      </header>
      {hasReportEvidence && (
        <div className="border-l-2 border-brand-teal pl-3 text-sm">
          <p className="flex items-center gap-2 font-semibold text-brand-pine">
            <FileText size={15} /> {linked ? "Named in your report" : "Related report topics"}
          </p>
          <p className="mt-1 break-words text-brand-ink-soft">
            {suggestion.evidence.map((line) => line.replace(/^Text: /, "")).join(" · ")}
          </p>
          <p className="mt-1 text-xs leading-5 text-brand-muted">
            {linked
              ? "This term names a structure. It does not pinpoint a finding."
              : "These terms give general context. No specific part has been selected from the report."}
          </p>
          {linked && linked !== selected && (
            <button
              type="button"
              className="mt-1 text-sm font-medium text-brand-teal underline"
              onClick={() => setSelected(linked)}
            >
              Return to {linked.label}
            </button>
          )}
        </div>
      )}
      {manual && (
        <p className="flex items-center gap-2 text-sm text-brand-ink-soft">
          <BookOpen size={16} /> Manual exploration is independent of your report.
        </p>
      )}
      {organId === "kidney" && !wrongSide && (
        <p className="text-sm font-medium">
          This reference shows a left kidney only. It cannot illustrate a right kidney finding.
        </p>
      )}
      {organId === "intestine" && (
        <p className="text-sm font-medium">Only the large intestine is shown.</p>
      )}
      {allowReview && localReview && !reviewScene && (
        <div className="rounded-xl border border-brand-line p-4 text-sm">
          <label className="block font-medium">
            Open {organId}.glb for local review
            <input
              type="file"
              accept=".glb"
              disabled={fileState === "reading"}
              className="mt-2 block w-full min-w-0 text-xs file:mr-2 file:rounded-lg file:bg-brand-mint file:px-3 file:py-2 file:text-brand-pine"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void openReview(file);
              }}
            />
          </label>
          <p role="status" className="mt-2 text-xs">
            {fileState === "invalid"
              ? "This file does not match the pinned review copy. Choose the matching model."
              : fileState === "reading"
                ? "Checking model…"
                : "Only the pinned reference file opens. It stays in this browser."}
          </p>
        </div>
      )}
      {available && localReview && (
        <p className="text-xs font-medium text-brand-muted">
          Local preview · Awaiting clinical and licensing review
        </p>
      )}
      {available && organId === "thyroid" && (
        <p className="text-sm">
          In the reference view, the gland is red and the surrounding cartilage is blue. Individual
          lobes are not separated.
        </p>
      )}
      {available && organId === "nose-sinus" && (
        <p className="text-sm">
          This view shows the nasal passages and frontal, ethmoid and sphenoid sinuses. The
          maxillary sinuses are not shown.
        </p>
      )}
      {available && organId === "stomach" && (
        <p className="text-sm">
          The round cutaway lets you see the stomach lining. It is part of the illustration. Choose
          Stomach lining, then Isolate, to explore the inner layer.
        </p>
      )}
      {available ? (
        <AnatomyStage
          entry={entry}
          reviewScene={reviewScene}
          selected={selected}
          onSelect={setSelected}
          guided={Boolean(linked && linked === selected)}
        />
      ) : (
        <p className="border-y border-brand-line py-4 text-sm text-brand-muted">
          {wrongSide
            ? "Only a left kidney model is available, so this right kidney reference stays in text."
            : "This 3D model is under review."}{" "}
          You can still use the written guide.
        </p>
      )}
      <section className="space-y-4" aria-label="Anatomy guide">
        {drivingLabs.length > 0 ? (
          <div>
            <div className="flex items-center justify-between gap-3">
              <h5 className="text-sm font-semibold text-brand-pine">Related structured results</h5>
              <Link
                href="/dashboard/trends"
                className="text-xs font-semibold text-brand-teal hover:text-brand-teal-deep hover:underline"
              >
                Compare past reports
              </Link>
            </div>
            <div className="mt-2 overflow-x-auto rounded-2xl border border-brand-line">
              <table className="min-w-[34rem] w-full text-left text-sm">
                <thead className="bg-brand-paper font-mono text-[10px] uppercase tracking-wider text-brand-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Test</th>
                    <th className="px-3 py-2 font-medium">Result</th>
                    <th className="px-3 py-2 font-medium">Printed range</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-muted">
                  {drivingLabs.map((lab, index) => (
                    <tr key={index}>
                      <td className="px-3 py-2 font-medium text-brand-pine">{lab.test}</td>
                      <td
                        className={`px-3 py-2 font-mono text-xs font-semibold ${lab.flag === "high" ? "text-rose-700" : "text-amber-700"}`}
                      >
                        <LabValue
                          value={lab.value}
                          unit={lab.unit}
                          original={lab.original}
                          ucumUnit={lab.ucumUnit}
                          canonicalValue={lab.canonicalValue}
                          confidence={lab.confidence}
                          correctionCount={lab.correctionCount}
                        />{" "}
                        · {lab.flag}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-brand-muted">
                        {printedRange(lab)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : labs.length > 0 && hasReportEvidence ? (
          <p className="rounded-2xl border border-brand-line bg-brand-paper p-3 text-sm leading-6 text-brand-muted">
            No flagged lab result matches these terms.
          </p>
        ) : null}

        {!manual && (
          <div>
            <h5 className="text-sm font-semibold text-brand-pine">
              Questions to take to your clinician
            </h5>
            <ol className="mt-2 space-y-2 text-sm leading-5 text-brand-ink-soft">
              {doctorQuestions.map((question, index) => (
                <li key={question} className="flex gap-2">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-mint font-mono text-[10px] font-bold text-brand-teal-deep">
                    {index + 1}
                  </span>
                  <span>{question}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>
      {!manual && caption && <CaptionBlock text={caption} allowTranslate={allowTranslate} />}
      <OrganRedFlags organId={entry.organId} />
      {available && (
        <p className="text-xs text-brand-muted">
          Model from{" "}
          <a
            target="_blank"
            rel="noreferrer"
            className="underline"
            href={atlas ? ATLAS_SOURCE : "https://humanatlas.io/3d-reference-library"}
          >
            {entry.attribution}
          </a>
          {atlas && (
            <>
              {" "}
              · Adapted under{" "}
              <a
                target="_blank"
                rel="noreferrer"
                className="underline"
                href="https://creativecommons.org/licenses/by-sa/4.0/"
              >
                CC BY-SA 4.0
              </a>
            </>
          )}
          . Colors and transparency adapted for teaching.
        </p>
      )}
    </div>
  );
}
