"use client";

// The voice agent widget (PatientVoiceAgent + @cloudflare/voice/react,
// ~18KB gz measured in chunk 4953) loads lazily: this route's first
// paint is the shell, and the agent chunk arrives after it instead of
// weighing First Load JS. The fallback keeps the same full-height box
// so the swap does not shift layout.
import dynamic from "next/dynamic";

const PatientVoiceAgent = dynamic(() => import("@/components/voice/PatientVoiceAgent"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center" role="status">
      <p className="text-sm text-brand-muted">Loading voice agent…</p>
    </div>
  ),
});

export default function VoiceAgentPage() {
  return (
    <main className="h-[calc(100dvh-3.5rem)] min-w-0 flex-1 overflow-hidden bg-muted md:h-dvh">
      <PatientVoiceAgent />
    </main>
  );
}
