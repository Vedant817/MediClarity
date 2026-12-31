"use client";

import { useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Camera, Mic2 } from "lucide-react";

const LiveCameraVoice = dynamic(() => import("@/components/voice/LiveCameraVoice"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center" role="status">
      <p className="text-sm text-brand-muted">Loading live camera assistant…</p>
    </div>
  ),
});

const PatientVoiceAgent = dynamic(() => import("@/components/voice/PatientVoiceAgent"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center" role="status">
      <p className="text-sm text-brand-muted">Loading voice agent…</p>
    </div>
  ),
});

const MODES = ["camera", "voice"] as const;
type VoiceMode = (typeof MODES)[number];

export default function VoiceAgentPage() {
  const [mode, setMode] = useState<VoiceMode>("camera");
  const tabRefs = useRef<Record<VoiceMode, HTMLButtonElement | null>>({
    camera: null,
    voice: null,
  });

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: VoiceMode) => {
    const idx = MODES.indexOf(current);
    let next: VoiceMode | null = null;
    if (event.key === "ArrowRight") next = MODES[(idx + 1) % MODES.length];
    else if (event.key === "ArrowLeft") next = MODES[(idx - 1 + MODES.length) % MODES.length];
    else if (event.key === "Home") next = MODES[0];
    else if (event.key === "End") next = MODES[MODES.length - 1];
    if (!next) return;
    event.preventDefault();
    setMode(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <main className="flex h-[calc(100dvh-3.5rem)] min-w-0 flex-1 flex-col overflow-hidden bg-muted md:h-dvh">
      <div className="flex shrink-0 items-center gap-2 border-b border-brand-line bg-card px-4 py-2">
        <div
          className="inline-flex rounded-lg border border-brand-line bg-brand-paper p-0.5"
          role="tablist"
          aria-label="Assistant mode"
        >
          <button
            ref={(el) => {
              tabRefs.current.camera = el;
            }}
            id="tab-camera"
            type="button"
            role="tab"
            aria-selected={mode === "camera"}
            aria-controls="panel-camera"
            tabIndex={mode === "camera" ? 0 : -1}
            onClick={() => setMode("camera")}
            onKeyDown={(e) => handleTabKeyDown(e, "camera")}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              mode === "camera"
                ? "bg-primary text-primary-foreground"
                : "text-brand-ink-soft hover:bg-card"
            }`}
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            Live Camera + Voice
          </button>
          <button
            ref={(el) => {
              tabRefs.current.voice = el;
            }}
            id="tab-voice"
            type="button"
            role="tab"
            aria-selected={mode === "voice"}
            aria-controls="panel-voice"
            tabIndex={mode === "voice" ? 0 : -1}
            onClick={() => setMode("voice")}
            onKeyDown={(e) => handleTabKeyDown(e, "voice")}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              mode === "voice"
                ? "bg-primary text-primary-foreground"
                : "text-brand-ink-soft hover:bg-card"
            }`}
          >
            <Mic2 className="h-3.5 w-3.5" aria-hidden="true" />
            Voice Call
          </button>
        </div>
      </div>

      <div
        id={mode === "camera" ? "panel-camera" : "panel-voice"}
        role="tabpanel"
        aria-labelledby={mode === "camera" ? "tab-camera" : "tab-voice"}
        className="min-h-0 flex-1 overflow-hidden"
      >
        {mode === "camera" ? (
          <section className="mx-auto h-full w-full max-w-[1500px] p-2 sm:p-3 lg:p-4">
            <LiveCameraVoice />
          </section>
        ) : (
          <PatientVoiceAgent />
        )}
      </div>
    </main>
  );
}
