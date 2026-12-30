"use client";

import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import { Html, OrbitControls } from "@react-three/drei";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { Activity, ArrowLeftRight, Eye, Focus, MapPin, Quote, RotateCcw } from "lucide-react";
import CaptionBlock from "./CaptionBlock";
import OrganRedFlags from "./OrganRedFlags";
import {
  ORGAN_DISPLAY_NAMES,
  VISUALIZATION_COPY,
  type OrganModelEntry,
  type VisualizationSuggestion,
} from "@/lib/anatomy/types";
import {
  buildDoctorQuestions,
  getHighlightMeaning,
  getOrganSummary,
  matchDrivingLabs,
  type DrivingLab,
} from "@/lib/anatomy/highlight-info";
import LabValue from "@/components/LabValue";
import {
  canShowReportMarker,
  resolveHotspot,
  shouldRenderMesh,
  stableModelScale,
} from "@/lib/anatomy/viewer";

export type OrganCompareProps = {
  entry: OrganModelEntry;
  suggestion: Pick<VisualizationSuggestion, "subRegion" | "relatedTo" | "confidence" | "evidence">;
  /** Plain-language caption, e.g. derived from the report summary. */
  caption: string;
  /**
   * Abnormal structured labs for the "why highlighted" card. Matched
   * conservatively against quoted evidence — see matchDrivingLabs.
   */
  labs?: DrivingLab[];
  /**
   * User hand-picked this organ (not system-suggested): the badge reads
   * "Manual choice" instead of a relevance percentage, which would be
   * meaningless and easy to misread as a probability.
   */
  manual?: boolean;
  /** Show the English/Hindi caption toggle (dialog only; off on public shares). */
  allowTranslate?: boolean;
};

function hasWebGL(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function NormalizedModel({
  url,
  hotspot,
  showMarker,
  markerOpacity,
}: {
  url: string;
  hotspot: { label: string; position: [number, number, number] } | null;
  showMarker: boolean;
  markerOpacity: number;
}) {
  const gltf = useLoader(GLTFLoader, url, (loader) => {
    loader.setMeshoptDecoder(MeshoptDecoder);
  });
  // Clone per canvas: useLoader caches one scene per URL, but a three.js
  // Object3D can have only one parent — sharing it would let the second
  // canvas steal the mesh from the first and render an empty panel.
  // clone(true) shares geometry/material (cheap) with a distinct hierarchy.
  const scene = useMemo(() => gltf.scene.clone(true), [gltf]);
  // Stable world-space fitting avoids a resize feedback loop when the report
  // dialog scrolls or Reset view remounts the canvas.
  const transform = useMemo(() => {
    const box = new THREE.Box3().setFromObject(scene);
    const size = new THREE.Vector3();
    box.getSize(size);
    const center = new THREE.Vector3();
    box.getCenter(center);
    return { offset: center.multiplyScalar(-1), scale: stableModelScale(size) };
  }, [scene]);
  const markerPosition = useMemo<[number, number, number] | null>(() => {
    if (!hotspot) return null;
    const point = new THREE.Vector3(...hotspot.position)
      .add(transform.offset)
      .multiplyScalar(transform.scale);
    point.z += 0.04;
    return [point.x, point.y, point.z];
  }, [hotspot, transform]);
  return (
    <>
      <group scale={transform.scale}>
        {/* Translation must be inside the scaled group so the model center is
            exactly at the OrbitControls target: scale * (point - center). */}
        <group position={transform.offset}>
          <primitive object={scene} />
        </group>
      </group>
      {showMarker && markerPosition ? (
        <LesionMarker position={markerPosition} opacity={markerOpacity} />
      ) : null}
    </>
  );
}

function LesionMarker({
  position,
  opacity,
}: {
  position: [number, number, number];
  opacity: number;
}) {
  return (
    <group position={position}>
      <Html center occlude zIndexRange={[20, 0]}>
        <span
          className="pointer-events-none grid size-4 place-items-center rounded-full border border-white bg-rose-700 font-mono text-[9px] font-bold leading-none text-white shadow-sm"
          style={{ opacity }}
        >
          1
        </span>
      </Html>
    </group>
  );
}

function CanvasLoader() {
  return (
    <Html center>
      <span className="animate-pulse rounded-full bg-white/90 px-3 py-1 font-mono text-[11px] text-brand-muted shadow-sm">
        Loading 3D…
      </span>
    </Html>
  );
}

type PanelId = "reference" | "guided";
type CameraView = {
  position: [number, number, number];
  source: PanelId | "preset";
  revision: number;
};

function SynchronizedControls({
  panelId,
  view,
  zoomEnabled,
  onViewChange,
}: {
  panelId: PanelId;
  view: CameraView;
  zoomEnabled: boolean;
  onViewChange: (source: PanelId, position: [number, number, number]) => void;
}) {
  const controls = useRef<OrbitControlsImpl>(null);
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);
  const applyingSharedView = useRef(false);

  useEffect(() => {
    if (view.source === panelId) return;
    applyingSharedView.current = true;
    camera.position.set(...view.position);
    controls.current?.target.set(0, 0, 0);
    controls.current?.update();
    invalidate();
    applyingSharedView.current = false;
  }, [camera, invalidate, panelId, view]);

  return (
    <OrbitControls
      ref={controls}
      target={[0, 0, 0]}
      enablePan={false}
      enableZoom={zoomEnabled}
      enableDamping={false}
      minPolarAngle={0.2}
      maxPolarAngle={Math.PI - 0.2}
      rotateSpeed={0.65}
      zoomSpeed={0.7}
      minDistance={2.75}
      maxDistance={4.5}
      onChange={() => {
        if (applyingSharedView.current) return;
        onViewChange(panelId, [camera.position.x, camera.position.y, camera.position.z]);
      }}
    />
  );
}

function OrganCanvas({
  url,
  camera,
  panelId,
  view,
  onViewChange,
  affected,
  hotspot,
  lesionOpacity,
}: {
  url: string;
  camera: OrganModelEntry["camera"];
  panelId: PanelId;
  view: CameraView;
  onViewChange: (source: PanelId, position: [number, number, number]) => void;
  affected: boolean;
  hotspot: { label: string; position: [number, number, number] };
  lesionOpacity: number;
}) {
  // onCreated fires once R3F measures the container and boots the WebGL
  // root. Until then the panel would be an empty black box (e.g. slow
  // layout, backgrounded tab), so keep an explicit loading veil on top.
  const [booted, setBooted] = useState(false);
  const [interactive, setInteractive] = useState(false);
  return (
    <div
      className="relative h-full cursor-grab active:cursor-grabbing"
      onPointerDown={() => setInteractive(true)}
      onPointerLeave={() => setInteractive(false)}
    >
      <Canvas
        dpr={[1, 2]}
        frameloop="demand"
        camera={{ position: view.position, fov: camera.fov }}
        gl={{ antialias: true, alpha: true }}
        style={{ background: "transparent" }}
        onCreated={() => setBooted(true)}
      >
        <ambientLight intensity={0.9} />
        <directionalLight position={[2.5, 4, 3]} intensity={1.4} />
        <directionalLight position={[-3, -1, -2]} intensity={0.35} />
        <Suspense fallback={<CanvasLoader />}>
          <NormalizedModel
            url={url}
            hotspot={affected ? hotspot : null}
            showMarker={affected}
            markerOpacity={lesionOpacity}
          />
        </Suspense>
        <SynchronizedControls
          panelId={panelId}
          view={view}
          zoomEnabled={interactive}
          onViewChange={onViewChange}
        />
        {!booted ? (
          <Html center zIndexRange={[50, 0]}>
            <span className="animate-pulse rounded-full bg-white/90 px-3 py-1 font-mono text-[11px] text-brand-muted shadow-sm">
              Preparing 3D view…
            </span>
          </Html>
        ) : null}
      </Canvas>
      {booted ? (
        <span
          className={`pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium shadow-sm ${
            interactive
              ? "bg-brand-teal-deep/90 text-white"
              : "border border-brand-line bg-white/90 text-brand-muted"
          }`}
        >
          {interactive ? "3D controls active · scroll to zoom" : "Drag to rotate in 3D"}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Error boundary around one canvas: a failed GLB load remounts the canvas
 * on the next source (CDN -> local fallback -> error card) instead of
 * crashing the dialog.
 */
class CanvasErrorBoundary extends Component<
  { onError: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

function PlaceholderCard({
  entry,
  suggestion,
  caption,
  allowTranslate = false,
}: OrganCompareProps) {
  const hotspots = Object.values(entry.hotspots);
  return (
    <div className="rounded-2xl border border-brand-line bg-card p-6 shadow-sm">
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-full bg-brand-mint">
          <Activity className="h-5 w-5 text-brand-teal" aria-hidden="true" />
        </span>
        <div>
          <p className="font-mono text-[11px] uppercase tracking-wider text-brand-muted">
            Educational illustration
          </p>
          <h3 className="text-lg font-semibold">{ORGAN_DISPLAY_NAMES[entry.organId]}</h3>
        </div>
      </div>
      <CaptionBlock text={caption} allowTranslate={allowTranslate} />
      {suggestion.relatedTo ? (
        <p className="mt-3 text-sm">
          <span className="font-semibold">{VISUALIZATION_COPY.relatedPrefix}:</span>{" "}
          {suggestion.relatedTo}
        </p>
      ) : null}
      {hotspots.length > 0 ? (
        <ul className="mt-3 space-y-2 text-sm text-brand-muted">
          {hotspots.map((hotspot) => {
            const key =
              Object.entries(entry.hotspots).find(([, value]) => value === hotspot)?.[0] ?? "";
            return (
              <li key={hotspot.label} className="flex gap-2">
                <span
                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-brand-teal"
                  aria-hidden="true"
                />
                <span>
                  <strong className="font-semibold text-brand-pine">{hotspot.label}.</strong>{" "}
                  {getHighlightMeaning(entry.organId, key)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <p className="mt-3 font-mono text-[11px] text-brand-muted">
        3D model for this organ is being added — same explanation, no 3D yet.
      </p>
      <div className="mt-4">
        <OrganRedFlags organId={entry.organId} />
      </div>
      <DisclaimerFooter entry={entry} />
    </div>
  );
}

function DisclaimerFooter({ entry }: { entry: OrganModelEntry }) {
  return (
    <div className="mt-4 space-y-1 border-t border-muted pt-3">
      <p className="text-xs font-semibold text-brand-ink-soft">{VISUALIZATION_COPY.disclaimer}</p>
      <p className="text-[11px] text-brand-muted">
        Illustrative reference geometry, not your scan. Source: {entry.attribution} ({entry.license}
        ).
      </p>
    </div>
  );
}

function LoadErrorCard({
  entry,
  suggestion,
  caption,
  allowTranslate = false,
  onRetry,
}: OrganCompareProps & { onRetry: () => void }) {
  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6">
      <h3 className="font-semibold text-amber-950">3D model could not be loaded</h3>
      <p className="mt-2 text-sm text-amber-900">
        Showing the explanation without 3D — check your connection and retry.
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 rounded-md bg-brand-teal px-4 py-2 text-sm font-semibold text-white hover:bg-brand-teal-deep"
      >
        Retry 3D
      </button>
      <div className="mt-4 rounded-2xl bg-card p-4">
        <PlaceholderCard
          entry={entry}
          suggestion={suggestion}
          caption={caption}
          allowTranslate={allowTranslate}
        />
      </div>
    </div>
  );
}

export default function OrganCompare(props: OrganCompareProps) {
  const { entry, suggestion, caption, manual = false, allowTranslate = false, labs = [] } = props;
  const [lesionOpacity, setLesionOpacity] = useState(0.85);
  const [sourceIndex, setSourceIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const [webgl] = useState(hasWebGL);
  const [cameraView, setCameraView] = useState<CameraView>({
    position: [...entry.camera.position],
    source: "preset",
    revision: 0,
  });

  const hotspot = useMemo(
    () => resolveHotspot(entry, suggestion.subRegion ?? null),
    [entry, suggestion.subRegion],
  );
  const confidence = Math.round(suggestion.confidence * 100);

  if (!shouldRenderMesh(entry) || !webgl) {
    return <PlaceholderCard {...props} allowTranslate={allowTranslate} />;
  }
  if (failed) {
    return (
      <LoadErrorCard
        {...props}
        allowTranslate={allowTranslate}
        onRetry={() => {
          setSourceIndex(0);
          setFailed(false);
        }}
      />
    );
  }

  // Local mirror first: same-origin (no CORS), instant, and private (no
  // third-party request leaks which organ was viewed). The HRA CDN sends no
  // Access-Control-Allow-Origin header, so browsers reject it — it stays
  // only as a secondary fallback.
  const sources = [entry.fallbackGlb, entry.glb];
  const url = sources[Math.min(sourceIndex, sources.length - 1)];
  const advanceSource = () => {
    if (sourceIndex < sources.length - 1) setSourceIndex(sourceIndex + 1);
    else setFailed(true);
  };
  const organSummary = getOrganSummary(entry.organId);
  const hasVerifiedRegion = Boolean(suggestion.subRegion && entry.hotspots[suggestion.subRegion]);
  const meaning = hasVerifiedRegion
    ? getHighlightMeaning(entry.organId, hotspot.key)
    : organSummary;
  const drivingLabs = matchDrivingLabs(labs, suggestion.evidence);
  const regionLabel = hasVerifiedRegion ? hotspot.label : ORGAN_DISPLAY_NAMES[entry.organId];
  const doctorQuestions = buildDoctorQuestions(regionLabel, drivingLabs);
  const hasReportEvidence = !manual && suggestion.evidence.some((line) => line.trim().length > 0);
  const hasMarker = canShowReportMarker(manual, suggestion.evidence, hasVerifiedRegion);

  const synchronizeView = (source: PanelId, position: [number, number, number]) => {
    setCameraView((current) => {
      const unchanged = current.position.every(
        (value, index) => Math.abs(value - position[index]) < 0.0001,
      );
      if (unchanged && current.source === source) return current;
      return { position, source, revision: current.revision + 1 };
    });
  };
  const applyPreset = (position: [number, number, number]) => {
    setCameraView((current) => ({ position, source: "preset", revision: current.revision + 1 }));
  };

  const canvasFigure = (
    panelId: PanelId,
    title: string,
    titleClass: string,
    borderClass: string,
  ) => (
    <figure className={`overflow-hidden rounded-2xl border bg-brand-paper ${borderClass}`}>
      <figcaption
        className={`border-b bg-card px-4 py-2 font-mono text-[11px] uppercase tracking-widest ${titleClass}`}
      >
        {title}
      </figcaption>
      <div className="h-72">
        <CanvasErrorBoundary key={`${url}-${panelId}`} onError={advanceSource}>
          <OrganCanvas
            url={url}
            camera={entry.camera}
            panelId={panelId}
            view={cameraView}
            onViewChange={synchronizeView}
            affected={panelId === "guided" && hasMarker}
            hotspot={hotspot}
            lesionOpacity={lesionOpacity}
          />
        </CanvasErrorBoundary>
      </div>
    </figure>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold">{ORGAN_DISPLAY_NAMES[entry.organId]}</h3>
        <span
          className="rounded-full bg-brand-mint px-2.5 py-0.5 font-mono text-[11px] font-semibold text-brand-teal"
          title={
            manual
              ? "You chose this organ yourself to explore — not a system suggestion"
              : "How closely the report text matched this illustration topic — not a diagnosis probability"
          }
        >
          {manual ? "Manual choice" : `Illustration relevance ${confidence}%`}
        </span>
        {suggestion.relatedTo ? (
          <span className="text-sm text-brand-muted">
            {VISUALIZATION_COPY.relatedPrefix}: {suggestion.relatedTo}
          </span>
        ) : null}
      </div>

      <p className="sr-only">
        3D illustration of {ORGAN_DISPLAY_NAMES[entry.organId]} for education. Left panel is the
        healthy reference; right panel{" "}
        {hasMarker
          ? `marks ${hotspot.label}`
          : hasReportEvidence
            ? "shows report-guided organ context without a region marker"
            : "is a manual anatomy exploration"}
        .
        {hasMarker
          ? " The rose marker is an illustration floating just above the surface — not tissue, not part of the body."
          : ""}
      </p>

      <p className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-2xl border border-brand-line bg-card px-4 py-2.5 text-xs text-brand-muted">
        <span>
          Both panels show the same {ORGAN_DISPLAY_NAMES[entry.organId]} mesh — left is the healthy
          reference, right is{" "}
          {hasReportEvidence ? "report-guided organ context" : "manual anatomy exploration"}.
        </span>
        {hasMarker ? (
          <span className="flex items-center gap-1.5">
            <span
              className="grid size-4 place-items-center rounded-full bg-rose-700 font-mono text-[9px] font-bold text-white"
              aria-hidden="true"
            >
              1
            </span>
            Marker 1 links to the explanation below; it is not tissue
          </span>
        ) : null}
        <span className="text-brand-muted">
          Drag in any direction for 3D · scroll after dragging to zoom
        </span>
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {canvasFigure(
          "reference",
          "Healthy reference",
          "text-brand-muted border-brand-line",
          "border-brand-line",
        )}
        {canvasFigure(
          "guided",
          hasMarker
            ? `Report-guided highlight · 1 ${hotspot.label}`
            : hasReportEvidence
              ? "Report-guided organ context"
              : "Anatomy exploration",
          hasReportEvidence ? "text-rose-700 border-rose-200" : "text-brand-teal border-brand-mint",
          hasReportEvidence ? "border-rose-200" : "border-brand-mint",
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border border-brand-line bg-card px-4 py-3">
        <span className="text-sm font-medium text-brand-teal-deep">
          Views stay synchronized · no automatic rotation
        </span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="3D camera views">
          <button
            type="button"
            onClick={() => applyPreset([0, 0, 3.2])}
            className="flex items-center gap-1 rounded-full border border-brand-line px-2.5 py-1 text-xs text-brand-muted hover:bg-brand-paper"
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" /> Front
          </button>
          <button
            type="button"
            onClick={() => applyPreset([0, 0, -3.2])}
            className="flex items-center gap-1 rounded-full border border-brand-line px-2.5 py-1 text-xs text-brand-muted hover:bg-brand-paper"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" /> Back
          </button>
          {hasMarker ? (
            <button
              type="button"
              onClick={() => applyPreset([0, 0, 2.8])}
              className="flex items-center gap-1 rounded-full border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
            >
              <Focus className="h-3.5 w-3.5" aria-hidden="true" /> Focus marker
            </button>
          ) : null}
        </div>
        {hasMarker ? (
          <label className="flex items-center gap-2 text-sm text-brand-muted">
            Marker visibility
            <input
              type="range"
              min={0.15}
              max={1}
              step={0.05}
              value={lesionOpacity}
              onChange={(event) => setLesionOpacity(Number(event.target.value))}
              aria-label="Marker visibility"
            />
          </label>
        ) : null}
        <button
          type="button"
          onClick={() => applyPreset([...entry.camera.position])}
          className="ml-auto flex items-center gap-1.5 rounded-full border border-brand-line px-3 py-1 text-sm text-brand-muted hover:bg-brand-paper"
          title="Put both panels back to the default camera — no need to hunt for the organ"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          Reset view
        </button>
      </div>

      <section
        aria-label={
          hasReportEvidence ? "Report-guided anatomy explanation" : "Anatomy exploration guide"
        }
        className="overflow-hidden rounded-2xl border border-brand-line bg-card shadow-sm"
      >
        <div className="grid lg:grid-cols-[0.9fr_1.1fr]">
          <div className="border-b border-brand-line p-5 lg:border-b-0 lg:border-r">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-brand-teal">
              Reference anatomy
            </p>
            <h4 className="mt-2 text-base font-semibold text-brand-pine">
              What this structure normally does
            </h4>
            <p className="mt-2 text-sm leading-6 text-brand-ink-soft">{organSummary}</p>

            <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50/60 p-4">
              <h5 className="flex items-center gap-2 text-sm font-semibold text-rose-950">
                {hasMarker ? (
                  <span className="grid size-5 place-items-center rounded-full bg-rose-700 font-mono text-[10px] text-white">
                    1
                  </span>
                ) : (
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                )}
                {hasMarker
                  ? hotspot.label
                  : hasReportEvidence
                    ? "Organ-level context"
                    : "Anatomy guide"}
              </h5>
              <p className="mt-2 text-sm leading-6 text-rose-950">{meaning}</p>
            </div>

            <div className="mt-4 rounded-2xl border border-brand-line bg-brand-paper p-4">
              <h5 className="text-sm font-semibold text-brand-pine">What this view cannot show</h5>
              <p className="mt-1 text-sm leading-6 text-brand-muted">
                {hasMarker
                  ? "This is generic reference anatomy, not your scan. The marker links a report cue to a learning location; it does not show damage, severity, or a disease shape."
                  : hasReportEvidence
                    ? "This is generic reference anatomy, not your scan. The report evidence supports organ-level context only, so no specific region is marked and no damage, severity, or disease shape is shown."
                    : "This is generic reference anatomy, not your scan. Manual exploration is not linked to your report and does not show damage, severity, or a disease shape."}
              </p>
            </div>
          </div>

          <div className="space-y-5 p-5">
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-brand-muted">
                {hasReportEvidence ? "Report cues used by the explainer" : "Exploration status"}
              </p>
              {hasReportEvidence ? (
                <ul className="mt-3 space-y-2">
                  {suggestion.evidence.map((line) => (
                    <li
                      key={line}
                      className="flex gap-2 rounded-lg border border-brand-line bg-brand-paper px-3 py-2 text-sm leading-5 text-brand-ink-soft"
                    >
                      <Quote
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-teal"
                        aria-hidden="true"
                      />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm leading-6 text-brand-muted">
                  You selected this organ for learning. No report evidence is attached, so no
                  report-linked marker or conclusion is shown.
                </p>
              )}
            </div>

            {drivingLabs.length > 0 ? (
              <div>
                <div className="flex items-center justify-between gap-3">
                  <h5 className="text-sm font-semibold text-brand-pine">
                    Related structured results
                  </h5>
                  <a
                    href="/dashboard/trends"
                    className="text-xs font-semibold text-brand-teal hover:text-brand-teal-deep hover:underline"
                  >
                    Compare past reports
                  </a>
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
                      {drivingLabs.map((lab) => (
                        <tr key={lab.test}>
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
                            {lab.refMin !== undefined || lab.refMax !== undefined
                              ? `${lab.refMin ?? "—"}–${lab.refMax ?? "—"}${lab.unit ? ` ${lab.unit}` : ""}`
                              : "Not printed"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : hasReportEvidence ? (
              <p className="rounded-2xl border border-brand-line bg-brand-paper p-3 text-sm leading-6 text-brand-muted">
                No abnormal structured lab was safely matched to these report cues, so none is
                linked to this explanation.
              </p>
            ) : null}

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
          </div>
        </div>
      </section>

      <CaptionBlock text={caption} allowTranslate={allowTranslate} />
      <OrganRedFlags organId={entry.organId} />
      <DisclaimerFooter entry={entry} />
    </div>
  );
}
