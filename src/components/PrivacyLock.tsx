"use client";

// D03 shared-device privacy mode: when the preference is on, the
// signed-in area locks itself visually after 2 minutes without input
// (pointer/keyboard/touch). This is a shoulder-surfing guard for
// shared devices — the session itself stays authenticated, and the
// unlock is a deliberate tap, not a credential prompt.
import { useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";

const IDLE_MS = 120_000;

export default function PrivacyLock() {
  const [enabled, setEnabled] = useState(false);
  const [locked, setLocked] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/settings", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data?.preferences?.privacyMode === true) setEnabled(true);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!enabled || locked) return;
    const arm = () => {
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setLocked(true), IDLE_MS);
    };
    const reset = () => arm();
    arm();
    const events = ["pointerdown", "keydown", "touchstart"] as const;
    for (const event of events) window.addEventListener(event, reset, { passive: true });
    return () => {
      window.clearTimeout(timerRef.current);
      for (const event of events) window.removeEventListener(event, reset);
    };
  }, [enabled, locked]);

  if (!enabled || !locked) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Screen locked"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-background/90 backdrop-blur-sm"
    >
      <div className="flex flex-col items-center gap-3 p-6 text-center">
        <Lock className="h-10 w-10 text-brand-teal" aria-hidden />
        <p className="text-lg font-semibold">Locked for privacy</p>
        <p className="max-w-sm text-sm text-brand-muted">
          This device was idle, so your records are hidden. Your session is still signed in — tap
          below to continue.
        </p>
        <Button onClick={() => setLocked(false)} className="bg-brand-teal hover:bg-brand-teal-deep">
          Unlock
        </Button>
      </div>
    </div>
  );
}
