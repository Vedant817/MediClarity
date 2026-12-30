"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVoiceAgent, type TranscriptMessage, type VoiceStatus } from "@cloudflare/voice/react";
import {
  AlertCircle,
  Bot,
  CircleStop,
  Headphones,
  HeartPulse,
  LoaderCircle,
  Languages,
  Mic,
  MicOff,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  Volume2,
  Wind,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  VOICE_LANGUAGES,
  type VoiceLocale,
  voiceLocaleForPreference,
} from "@/config/voice-languages";
import { speechWatchdogMs, splitSpeechChunks } from "@/lib/speech-timing";
import { useSessionIdentity } from "@/components/SessionIdentity";

type VoiceSession = {
  host: string;
  name: string;
  token: string;
  expiresAt: number;
  agent?: string;
  locale: VoiceLocale;
  maxSeconds?: number;
};

const stateCopy: Record<VoiceStatus, { label: string; detail: string }> = {
  idle: {
    label: "Ready when you are",
    detail: "Start a private voice session or type a question below.",
  },
  listening: {
    label: "Listening",
    detail: "Speak naturally. Pause when you are finished.",
  },
  thinking: {
    label: "Checking your record",
    detail: "MediClarity is preparing a grounded answer.",
  },
  speaking: {
    label: "Speaking",
    detail: "Press Stop speaking (or Esc) to interrupt, or enable Headphones for voice barge-in.",
  },
};

const CAP_REASON_COPY: Record<string, string> = {
  max_duration:
    "This voice session reached its maximum length. Start a new session to continue asking questions.",
  idle_timeout:
    "This voice session ended after a quiet period to save your voice minutes. Start a new session anytime.",
  quota_exhausted: "You have used this month's voice minutes limit.",
};

const MIC_BLOCKED_COPY =
  "Microphone access was blocked — allow microphone permission for this site in your browser settings, then try again.";
const NETWORK_COPY =
  "Could not connect to the voice service. Check your connection, then try again.";
// Shown when a start attempt fails or times out before the microphone ever
// succeeded (no prompt granted): actionable mic guidance, distinct from the
// network copy reserved for genuine mid-call drops.
const MIC_UNAVAILABLE_COPY =
  "Microphone access seems unavailable — allow microphone permission for this site in your browser settings, then try again.";
const PREPARING_TIMEOUT_MS = 15_000;
const MIC_DENIED_RE =
  /microphone access denied|microphone access is blocked|permission denied|notallowed/i;

// The voice SDK swallows getUserMedia failures into its own error string, so
// classify by DOMException name first (NotAllowedError on denial) and only
// then by message text.
function startCallErrorCopy(error: unknown, micPromptSucceeded = false): string {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  const haystack = `${name} ${message}`.toLowerCase();
  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    /notallowed|permission denied|access denied|denied/.test(haystack)
  ) {
    return MIC_BLOCKED_COPY;
  }
  if (name === "NotFoundError" || /notfound|no microphone|device not found/.test(haystack)) {
    return "No microphone was found on this device. Connect a microphone, then try again.";
  }
  if (
    name === "NotReadableError" ||
    /notreadable|could not be opened|in use by another/.test(haystack)
  ) {
    return "Your microphone could not be opened — it may be in use by another app. Close it there, then try again.";
  }
  if (/not connected|connection/.test(haystack)) {
    return micPromptSucceeded ? NETWORK_COPY : MIC_UNAVAILABLE_COPY;
  }
  // Pre-active failures that are not recognizably microphone-specific get
  // the actionable microphone guidance instead of a raw SDK string.
  return micPromptSucceeded
    ? message || "Microphone access failed. Check your browser microphone settings, then try again."
    : MIC_UNAVAILABLE_COPY;
}

// Map SDK error strings onto the same guidance. A "Connection lost" (or
// not-connected) failure before the call ever became active means the
// microphone/start never succeeded, so surface the microphone guidance;
// after a successful start it is a genuine mid-call drop and keeps the
// SDK's own copy.
function describeSdkError(error: string | null, micPromptSucceeded = false): string | null {
  if (!error) return null;
  if (MIC_DENIED_RE.test(error)) {
    return MIC_BLOCKED_COPY;
  }
  if (/connection lost/i.test(error)) {
    return micPromptSucceeded ? error : MIC_UNAVAILABLE_COPY;
  }
  if (/cannot start call: not connected/i.test(error)) {
    return micPromptSucceeded ? NETWORK_COPY : MIC_UNAVAILABLE_COPY;
  }
  return error;
}

const waveform = [0.45, 0.72, 0.38, 0.88, 0.58, 1, 0.64, 0.82, 0.42, 0.7, 0.5];
const MAX_SPOKEN_MESSAGE_IDS = 200;

// Device-local only: turns live in this browser's localStorage (never
// server-stored state), keyed by signed-in user id, capped, and cleared on
// Clear / sign-out. The SDK owns the live transcript and resets it to [] on
// every new session, so completed segments are frozen into pastTurns below
// and restored turns seed that list — reload/WS teardown no longer loses
// the visible conversation.
const VOICE_TURNS_STORAGE_PREFIX = "mediclarity-voice-turns:";
// Last minted session id, kept in sessionStorage (tab-scoped: survives a
// reload in this tab, never shared with other tabs) so a mint after a
// reload/drop can name THIS tab's prior lease via replaceSessionId instead
// of hitting 409 until expiry — without another tab's live call ever
// being replaced from here. (In-memory ref is gone after reload;
// pagehide release is best-effort.)
const VOICE_SESSION_STORAGE_PREFIX = "mediclarity-voice-session:";
const MAX_STORED_TURNS = 50;
const MAX_STORED_TURN_TEXT = 500;

function parseStoredVoiceTurns(raw: string | null): TranscriptMessage[] | null {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const turns: TranscriptMessage[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Record<string, unknown>;
    if (
      (candidate.role !== "user" && candidate.role !== "assistant") ||
      typeof candidate.text !== "string" ||
      !candidate.text ||
      typeof candidate.timestamp !== "number" ||
      !Number.isFinite(candidate.timestamp)
    ) {
      continue;
    }
    turns.push({
      role: candidate.role,
      text: candidate.text.slice(0, MAX_STORED_TURN_TEXT),
      timestamp: candidate.timestamp,
    });
  }
  return turns.slice(-MAX_STORED_TURNS);
}

function normalizeHost(host: string) {
  return host
    .replace(/^https?:\/\//, "")
    .replace(/^wss?:\/\//, "")
    .replace(/\/$/, "");
}

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function getSession(value: unknown): VoiceSession {
  if (!value || typeof value !== "object") {
    throw new Error("The voice service returned an invalid session.");
  }

  const candidate = value as Partial<VoiceSession> & {
    workerUrl?: unknown;
    sessionId?: unknown;
    capabilityToken?: unknown;
    expiresAt?: unknown;
    maxSeconds?: unknown;
  };
  const host = typeof candidate.host === "string" ? candidate.host : candidate.workerUrl;
  const name = typeof candidate.name === "string" ? candidate.name : candidate.sessionId;
  const token = typeof candidate.token === "string" ? candidate.token : candidate.capabilityToken;
  const expiresAt =
    typeof candidate.expiresAt === "string" ? Date.parse(candidate.expiresAt) : Number.NaN;
  if (
    typeof host !== "string" ||
    typeof name !== "string" ||
    typeof token !== "string" ||
    !host ||
    !name ||
    !token ||
    !Number.isFinite(expiresAt)
  ) {
    throw new Error("The voice session is missing connection details.");
  }

  if (
    candidate.locale !== undefined &&
    !VOICE_LANGUAGES.some((language) => language.locale === candidate.locale)
  ) {
    throw new Error("The voice session returned an unsupported language.");
  }
  const maxSeconds =
    typeof candidate.maxSeconds === "number" &&
    Number.isFinite(candidate.maxSeconds) &&
    candidate.maxSeconds > 0
      ? Math.floor(candidate.maxSeconds)
      : undefined;

  return {
    host: normalizeHost(host),
    name,
    token,
    expiresAt,
    agent: candidate.agent,
    locale: (candidate.locale as VoiceLocale | undefined) ?? "en-IN",
    maxSeconds,
  };
}

function readPriorVoiceSessionId(userId: string | null): string | null {
  if (!userId) return null;
  try {
    const value = window.sessionStorage.getItem(`${VOICE_SESSION_STORAGE_PREFIX}${userId}`);
    return value && /^[A-Za-z0-9_-]{16,128}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

function rememberVoiceSessionId(userId: string | null, sessionId: string): void {
  if (!userId) return;
  try {
    window.sessionStorage.setItem(`${VOICE_SESSION_STORAGE_PREFIX}${userId}`, sessionId);
  } catch {
    /* storage unavailable; replace-on-mint simply falls back to lease expiry */
  }
}

function forgetVoiceSessionId(userId: string | null): void {
  if (!userId) return;
  try {
    window.sessionStorage.removeItem(`${VOICE_SESSION_STORAGE_PREFIX}${userId}`);
    // Clear any legacy localStorage copy from the brief shared-storage version.
    window.localStorage.removeItem(`${VOICE_SESSION_STORAGE_PREFIX}${userId}`);
  } catch {
    /* storage unavailable */
  }
}

function releaseSessionLeaseKeepalive(sessionId: string): void {
  try {
    void fetch("/api/voice/session", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId }),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Best-effort cleanup on unload.
  }
}

export default function PatientVoiceAgent() {
  const [session, setSession] = useState<VoiceSession | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState(false);
  const [isStartingCall, setIsStartingCall] = useState(false);
  const [startAttemptPending, setStartAttemptPending] = useState(false);
  const [selectedLocale, setSelectedLocale] = useState<VoiceLocale>("en-IN");
  const [startRequested, setStartRequested] = useState(false);
  const [noiseMode, setNoiseMode] = useState<"standard" | "noisy">("standard");
  const [headphonesMode, setHeadphonesMode] = useState(false);
  const [browserSpeaking, setBrowserSpeaking] = useState(false);
  const [deviceVoiceAvailable, setDeviceVoiceAvailable] = useState<boolean | null>(null);
  const [voiceSupport, setVoiceSupport] = useState<Record<string, boolean> | null>(null);
  const [text, setText] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [capNotice, setCapNotice] = useState<string | null>(null);
  const [reconnectNotice, setReconnectNotice] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  // Server-derived identity (ADR-0028 mirrors Clerk's user shape); absent
  // user id means persistence is skipped entirely.
  const { user } = useSessionIdentity();
  const userId = user?.id ?? null;
  // Ref mirror so the stable loadSession callback can key persisted
  // session storage by the current user without re-creating itself.
  const userIdRef = useRef<string | null>(null);
  userIdRef.current = userId;
  const [hydratedUserId, setHydratedUserId] = useState<string | null>(null);
  // Owner of the turns currently in pastTurns / the live segment. During an
  // account switch this still names the previous user until the restore
  // effect below lands, which is how display/persistence know to hide and
  // never save the previous user's turns under the new user's key.
  const [turnsOwnerId, setTurnsOwnerId] = useState<string | null>(null);
  // Frozen turns: restored storage plus completed SDK segments. The live
  // SDK segment is appended for display; see the freeze logic below.
  const [pastTurns, setPastTurns] = useState<TranscriptMessage[]>([]);
  const [segmentHiddenCount, setSegmentHiddenCount] = useState(0);

  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const spokenMessageIdsRef = useRef(new Set<string>());
  const lastSpokenRef = useRef<{ text: string; locale: VoiceLocale } | null>(null);
  const browserInterruptChunksRef = useRef(0);
  const isMutedRef = useRef(false);
  const mutedForTtsRef = useRef(false);
  const toggleMuteRef = useRef<() => void>(() => undefined);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const speechQueueIdRef = useRef(0);
  const ttsWatchdogRef = useRef<number | null>(null);
  const speakingPollRef = useRef<number | null>(null);
  const renewedSessionRef = useRef<string | null>(null);
  const localeUserSelectedRef = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  // Mirrors for the mint-time resume seed (see loadSession): the last spoken
  // turns must be readable inside its stable useCallback without re-creating it.
  const transcriptRef = useRef<Array<{ role: string; text: string }>>([]);
  // Combined visible history (restored pastTurns + live segment, Clear-hidden
  // excluded): the resume seed must come from here, not the SDK transcript
  // alone, or a reload-resumed session would seed nothing.
  const visibleTurnsRef = useRef<Array<{ role: string; text: string }>>([]);
  const connectedRef = useRef(false);

  const reconnectTimerRef = useRef<number | null>(null);
  const headphonesModeRef = useRef(headphonesMode);
  const everConnectedRef = useRef(false);
  const callWasActiveRef = useRef(false);
  const micFailureRef = useRef(false);
  const prevActiveRef = useRef(false);
  headphonesModeRef.current = headphonesMode;
  activeSessionIdRef.current = session?.name ?? null;

  const loadSession = useCallback(async (locale: VoiceLocale, startAfterConnect = false) => {
    setIsLoadingSession(true);
    setSessionError(null);
    setLocalError(null);
    setCapNotice(null);

    try {
      // Resume seed: only on a fresh mint with no live connection (first
      // start after a drop/reload, or a deliberate new session) and only
      // when turns exist — a first-ever start sends none. The server
      // sanitizes and caps this; it is never sent while a call is active.
      const recentTurns = connectedRef.current
        ? []
        : visibleTurnsRef.current
            .slice(-12)
            .flatMap((message) =>
              (message.role === "user" || message.role === "assistant") && message.text.trim()
                ? [{ role: message.role, content: message.text.slice(0, 500) }]
                : [],
            );
      const priorSessionId = connectedRef.current
        ? null
        : (activeSessionIdRef.current ?? readPriorVoiceSessionId(userIdRef.current));
      const response = await fetch("/api/voice/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          locale,
          // A previous mint whose start failed (e.g. mic unavailable) may
          // still hold the server session lease. Naming it lets the server
          // release that lease in this same request instead of rejecting
          // this retry with a 409 "already active" while the UI is idle.
          // After a reload the in-memory id is gone, so fall back to the
          // persisted per-user session id from the pre-reload mint.
          // Never sent while connected: a live call keeps its lease.
          ...(priorSessionId ? { replaceSessionId: priorSessionId } : {}),
          ...(recentTurns.length > 0 ? { recentTurns } : {}),
        }),
        cache: "no-store",
        credentials: "same-origin",
      });
      const payload = (await response.json().catch(() => null)) as unknown;

      if (!response.ok) {
        const message =
          payload && typeof payload === "object" && "error" in payload
            ? String((payload as { error: unknown }).error)
            : "Could not create a secure voice session.";
        throw new Error(message);
      }

      const nextSession = getSession(payload);
      renewedSessionRef.current = null;
      rememberVoiceSessionId(userIdRef.current, nextSession.name);
      setSession(nextSession);
      setRemainingSeconds(nextSession.maxSeconds ?? null);
      setStartRequested(startAfterConnect);
      setStartAttemptPending(startAfterConnect);
    } catch (error) {
      setSession(null);
      setStartRequested(false);
      setStartAttemptPending(false);
      setRemainingSeconds(null);
      // Same rule as the start-call classifier: a network failure gets the
      // friendly copy, never the raw "Failed to fetch" TypeError verbatim.
      const isNetworkError =
        error instanceof TypeError ||
        /failed to fetch|networkerror|load failed/i.test(
          error instanceof Error ? error.message : "",
        );
      setSessionError(
        isNetworkError
          ? NETWORK_COPY
          : error instanceof Error
            ? error.message
            : "Could not connect to the voice service.",
      );
    } finally {
      setIsLoadingSession(false);
    }
  }, []);

  useEffect(() => {
    void fetch("/api/settings", { cache: "no-store", credentials: "same-origin" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!localeUserSelectedRef.current) {
          setSelectedLocale(voiceLocaleForPreference(data?.preferences?.locale));
        }
      })
      .catch(() => undefined);
  }, []);

  const {
    status,
    transcript,
    interimTranscript,
    audioLevel,
    isMuted,
    connected,
    error,
    outputDeviceError,
    startCall,
    endCall,
    toggleMute,
    sendText,
    sendJSON,
    lastCustomMessage,
  } = useVoiceAgent({
    agent: session?.agent || "PatientVoiceAgent",
    name: session?.name || "pending",
    host: session?.host,
    query: session ? { token: session.token } : undefined,
    enabled: Boolean(session),
    silenceThreshold: noiseMode === "noisy" ? 0.08 : 0.05,
    silenceDurationMs: noiseMode === "noisy" ? 900 : 700,
    interruptThreshold: noiseMode === "noisy" ? 0.18 : 0.14,
    interruptChunks: noiseMode === "noisy" ? 8 : 6,
    onReconnect: () => {
      setReconnectNotice(true);
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = window.setTimeout(() => setReconnectNotice(false), 3500);
    },
  });

  transcriptRef.current = transcript;
  connectedRef.current = connected;

  // A start that fails before the call becomes active must release both the
  // SDK call and the server session lease. The lease otherwise survives
  // until its expiry (session allowance + grace), so the next mint — the
  // error banner's Retry — is rejected 409 "A voice session is already
  // active." while the UI sits idle. Mirrors finishCall's teardown.
  const abandonFailedStart = useCallback(() => {
    const id = activeSessionIdRef.current;
    callWasActiveRef.current = false;
    micFailureRef.current = false;
    endCall();
    if (id) releaseSessionLeaseKeepalive(id);
    forgetVoiceSessionId(userIdRef.current);
    setSession(null);
    setRemainingSeconds(null);
    setStartRequested(false);
    setStartAttemptPending(false);
    setIsStartingCall(false);
  }, [endCall]);

  // The SDK resets its transcript to [] whenever a new session client is
  // created (new/renewed session) and streams assistant text by replacing
  // the last entry. Freeze the completed segment into pastTurns during
  // render when the array shrinks, so nothing is lost or duplicated and
  // streaming updates keep flowing through the live segment.
  const [prevTranscript, setPrevTranscript] = useState<TranscriptMessage[]>(transcript);
  if (transcript !== prevTranscript) {
    if (transcript.length < prevTranscript.length && prevTranscript.length > 0) {
      const completed = prevTranscript.slice(segmentHiddenCount);
      if (completed.length > 0) {
        setPastTurns((prev) => [...prev, ...completed]);
      }
      setSegmentHiddenCount(0);
    }
    setPrevTranscript(transcript);
  }
  // Turns are only visible while they belong to the signed-in user. On an
  // account switch (or sign-out) the owner still names the previous user
  // until the restore effect lands, so the previous user's turns render as
  // nothing instead of flashing — or being saved — under the new identity.
  const turnsVisible = turnsOwnerId === userId;
  const liveTurns = useMemo(
    () => transcript.slice(segmentHiddenCount),
    [segmentHiddenCount, transcript],
  );
  const displayTurns = useMemo(
    () => (turnsVisible ? [...pastTurns, ...liveTurns] : []),
    [liveTurns, pastTurns, turnsVisible],
  );
  visibleTurnsRef.current = displayTurns;
  // Persist only completed turns: frozen pastTurns plus the live segment
  // minus an in-flight last assistant entry. The SDK streams assistant
  // text by replacing that entry chunk by chunk, so persisting it would
  // restore a partial reply as if complete (and rewrite storage per
  // chunk). Completion is tracked separately from the connection: once
  // the last assistant entry's text is stable for a short settle window
  // it counts as finished and persists even while still connected, so a
  // reload/navigation after the answer loses neither display nor seed.
  // On disconnect everything is finalized and saved. User entries and
  // non-final assistant entries are complete as soon as a newer entry
  // follows them.
  const [settledAssistantKey, setSettledAssistantKey] = useState<string | null>(null);
  useEffect(() => {
    const last = liveTurns[liveTurns.length - 1];
    if (!connected || last?.role !== "assistant") return;
    // Never settle while the worker is still generating ("thinking"): a
    // mid-stream stall longer than the window would otherwise persist a
    // partial reply as if it were the finished answer. Text stability
    // plus a non-generating status is the completion signal available.
    if (status === "thinking") return;
    const key = `${last.timestamp}:${last.text}`;
    const timer = window.setTimeout(() => setSettledAssistantKey(key), 3_000);
    return () => window.clearTimeout(timer);
  }, [connected, liveTurns, status]);
  const persistedTurns = useMemo(() => {
    if (!turnsVisible) return [];
    const lastLive = liveTurns[liveTurns.length - 1];
    const lastSettled =
      lastLive?.role === "assistant" &&
      settledAssistantKey === `${lastLive.timestamp}:${lastLive.text}`;
    const completedLive =
      connected && lastLive?.role === "assistant" && !lastSettled
        ? liveTurns.slice(0, -1)
        : liveTurns;
    return [...pastTurns, ...completedLive];
  }, [connected, liveTurns, pastTurns, settledAssistantKey, turnsVisible]);

  // Restore this user's stored turns once; the hydrated flag gates saving
  // until the restore render lands, so the initial [] can never wipe storage.
  // Hiding the live segment at the current transcript length keeps any
  // segment owned by a previous user (or started before hydration) out of
  // the new user's display and storage; entries appended after the switch
  // belong to the new owner and become visible/persisted normally.
  useEffect(() => {
    if (!userId) {
      setPastTurns([]);
      setSegmentHiddenCount(transcriptRef.current.length);
      setTurnsOwnerId(null);
      setHydratedUserId(null);
      return;
    }
    const key = `${VOICE_TURNS_STORAGE_PREFIX}${userId}`;
    let restored: TranscriptMessage[] = [];
    try {
      const parsed = parseStoredVoiceTurns(window.localStorage.getItem(key));
      if (parsed === null) {
        // Corrupted storage: start empty and overwrite it.
        try {
          window.localStorage.setItem(key, "[]");
        } catch {
          /* storage unavailable */
        }
      } else {
        restored = parsed;
      }
    } catch {
      restored = [];
    }
    setPastTurns(restored);
    setSegmentHiddenCount(transcriptRef.current.length);
    setTurnsOwnerId(userId);
    setHydratedUserId(userId);
  }, [userId]);

  // Last serialized payload written per mount, so streaming re-renders
  // whose persisted content is unchanged never rewrite storage.
  const lastPersistedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!userId || hydratedUserId !== userId || turnsOwnerId !== userId) return;
    const key = `${VOICE_TURNS_STORAGE_PREFIX}${userId}`;
    const serialized =
      persistedTurns.length === 0
        ? null
        : JSON.stringify(
            persistedTurns.slice(-MAX_STORED_TURNS).map((message) => ({
              role: message.role,
              text: message.text.slice(0, MAX_STORED_TURN_TEXT),
              timestamp: message.timestamp,
            })),
          );
    if (serialized === lastPersistedRef.current) return;
    lastPersistedRef.current = serialized;
    try {
      if (serialized === null) {
        window.localStorage.removeItem(key);
        return;
      }
      window.localStorage.setItem(key, serialized);
    } catch {
      /* device-local persistence is best-effort */
    }
  }, [hydratedUserId, persistedTurns, turnsOwnerId, userId]);

  useEffect(() => {
    if (connected) everConnectedRef.current = true;
  }, [connected]);

  useEffect(() => {
    if (!session || !connected || session.maxSeconds === undefined) return;
    setRemainingSeconds(session.maxSeconds);
    const interval = window.setInterval(() => {
      setRemainingSeconds((prev) => (prev !== null && prev > 0 ? prev - 1 : prev));
    }, 1_000);
    return () => window.clearInterval(interval);
  }, [connected, session]);

  // Release the session lease on tab hide/close so refresh doesn't trigger 409.
  useEffect(() => {
    const handlePageHide = () => {
      const id = activeSessionIdRef.current;
      if (id) releaseSessionLeaseKeepalive(id);
    };
    window.addEventListener("pagehide", handlePageHide);
    return () => window.removeEventListener("pagehide", handlePageHide);
  }, []);

  useEffect(() => {
    if (!session || connected || !everConnectedRef.current) return;

    const renew = () => {
      if (renewedSessionRef.current === session.name) return;
      renewedSessionRef.current = session.name;
      const resumeCall = startRequested || status !== "idle";
      void loadSession(session.locale, resumeCall);
    };
    const delay = Math.max(0, session.expiresAt - Date.now() + 1_000);
    const timeout = window.setTimeout(renew, delay);
    return () => window.clearTimeout(timeout);
  }, [connected, loadSession, session, startRequested, status]);

  isMutedRef.current = isMuted;
  toggleMuteRef.current = toggleMute;

  const clearTtsTimers = useCallback(() => {
    if (ttsWatchdogRef.current !== null) {
      window.clearTimeout(ttsWatchdogRef.current);
      ttsWatchdogRef.current = null;
    }
    if (speakingPollRef.current !== null) {
      window.clearInterval(speakingPollRef.current);
      speakingPollRef.current = null;
    }
  }, []);

  const releaseTtsMute = useCallback(() => {
    clearTtsTimers();
    setBrowserSpeaking(false);
    if (!mutedForTtsRef.current) return;
    mutedForTtsRef.current = false;
    if (isMutedRef.current) toggleMuteRef.current();
  }, [clearTtsTimers]);

  const stopSpeaking = useCallback(
    (notifyWorker = true) => {
      speechQueueIdRef.current += 1;
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      releaseTtsMute();
      if (notifyWorker) sendJSON({ type: "interrupt" });
    },
    [releaseTtsMute, sendJSON],
  );

  const speakChunks = useCallback(
    (spokenText: string, locale: VoiceLocale) => {
      if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
        setLocalError(
          "This device does not provide speech output. You can continue using the visible transcript and typed input.",
        );
        return;
      }
      const chunks = splitSpeechChunks(spokenText.slice(0, 6_000));
      if (chunks.length === 0) return;

      const queueId = speechQueueIdRef.current + 1;
      speechQueueIdRef.current = queueId;
      window.speechSynthesis.cancel();
      clearTtsTimers();

      const voices = window.speechSynthesis.getVoices();
      const lowerLocale = locale.toLowerCase();
      const baseLang = lowerLocale.split("-")[0];
      const preferredVoice =
        voices.find((voice) => voice.lang.toLowerCase() === lowerLocale) ??
        voices.find((voice) => voice.lang.toLowerCase().split("-")[0] === baseLang) ??
        null;

      const playIndex = (index: number) => {
        if (queueId !== speechQueueIdRef.current) return;
        if (index >= chunks.length) {
          releaseTtsMute();
          return;
        }
        const chunk = chunks[index];
        const utterance = new SpeechSynthesisUtterance(chunk);
        utteranceRef.current = utterance;
        utterance.lang = locale;
        utterance.rate = 1.02;
        utterance.voice = preferredVoice;
        utterance.onstart = () => {
          if (queueId !== speechQueueIdRef.current) return;
          setBrowserSpeaking(true);
          if (!headphonesModeRef.current && !mutedForTtsRef.current && !isMutedRef.current) {
            mutedForTtsRef.current = true;
            toggleMuteRef.current();
          }
          if (speakingPollRef.current !== null) window.clearInterval(speakingPollRef.current);
          speakingPollRef.current = window.setInterval(() => {
            if (
              queueId === speechQueueIdRef.current &&
              !window.speechSynthesis.speaking &&
              !window.speechSynthesis.pending
            ) {
              clearTtsTimers();
              playIndex(index + 1);
            }
          }, 400);
        };
        utterance.onend = () => {
          if (queueId !== speechQueueIdRef.current) return;
          clearTtsTimers();
          playIndex(index + 1);
        };
        utterance.onerror = () => {
          if (queueId !== speechQueueIdRef.current) return;
          releaseTtsMute();
        };
        window.speechSynthesis.speak(utterance);
        ttsWatchdogRef.current = window.setTimeout(() => {
          if (queueId !== speechQueueIdRef.current) return;
          window.speechSynthesis.cancel();
          playIndex(index + 1);
        }, speechWatchdogMs(chunk));
      };

      playIndex(0);
    },
    [clearTtsTimers, headphonesMode, releaseTtsMute],
  );

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [displayTurns, interimTranscript]);

  useEffect(() => {
    if (!startRequested || !connected || !session) return;
    setStartRequested(false);
    setIsStartingCall(true);
    setStartAttemptPending(true);
    callWasActiveRef.current = false;
    micFailureRef.current = false;
    void startCall()
      .catch((callError: unknown) => {
        const copy = startCallErrorCopy(callError, callWasActiveRef.current);
        abandonFailedStart();
        setLocalError(copy);
      })
      .finally(() => setIsStartingCall(false));
  }, [abandonFailedStart, connected, session, startCall, startRequested]);

  useEffect(() => {
    if (!("speechSynthesis" in window)) {
      setDeviceVoiceAvailable(false);
      setVoiceSupport(
        Object.fromEntries(VOICE_LANGUAGES.map((language) => [language.locale, false])),
      );
      return;
    }
    const updateAvailability = () => {
      const voices = window.speechSynthesis.getVoices().map((voice) => voice.lang.toLowerCase());
      if (!voices.length) {
        setDeviceVoiceAvailable(null);
        setVoiceSupport(null);
        return;
      }
      const support = Object.fromEntries(
        VOICE_LANGUAGES.map((language) => {
          const locale = language.locale.toLowerCase();
          const base = locale.split("-")[0];
          return [
            language.locale,
            voices.some((voice) => voice === locale || voice.split("-")[0] === base),
          ];
        }),
      );
      setVoiceSupport(support);
      setDeviceVoiceAvailable(support[selectedLocale] ?? false);
    };
    updateAvailability();
    window.speechSynthesis.addEventListener("voiceschanged", updateAvailability);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", updateAvailability);
  }, [selectedLocale]);

  useEffect(() => {
    if (!lastCustomMessage || typeof lastCustomMessage !== "object") return;
    const message = lastCustomMessage as Record<string, unknown>;

    // Handle server-initiated session cap stops cleanly instead of silent disconnect.
    if (message.type === "voice_cap_reached") {
      const reason = typeof message.reason === "string" ? message.reason : "max_duration";
      stopSpeaking(false);
      setCapNotice(CAP_REASON_COPY[reason] ?? CAP_REASON_COPY.max_duration);
      const id = activeSessionIdRef.current;
      endCall();
      if (id) releaseSessionLeaseKeepalive(id);
      setSession(null);
      setRemainingSeconds(null);
      setStartRequested(false);
      return;
    }

    const expectedLocale = session?.locale ?? selectedLocale;
    if (
      message.type !== "browser_tts" ||
      typeof message.id !== "string" ||
      typeof message.text !== "string" ||
      message.locale !== expectedLocale ||
      spokenMessageIdsRef.current.has(message.id)
    ) {
      return;
    }

    // Bounded FIFO deduplication (preserves recent IDs instead of wiping all).
    spokenMessageIdsRef.current.add(message.id);
    if (spokenMessageIdsRef.current.size > MAX_SPOKEN_MESSAGE_IDS) {
      const oldest = spokenMessageIdsRef.current.values().next().value;
      if (typeof oldest === "string") spokenMessageIdsRef.current.delete(oldest);
    }

    lastSpokenRef.current = { text: message.text, locale: expectedLocale };
    speakChunks(message.text, expectedLocale);
  }, [endCall, lastCustomMessage, selectedLocale, session?.locale, speakChunks, stopSpeaking]);

  // Hands-free voice barge-in works cleanly when headphones mode is enabled
  // (speaker echo is absent so the mic stays open while AI speaks).
  useEffect(() => {
    if (!headphonesMode || !browserSpeaking || mutedForTtsRef.current || isMuted) {
      browserInterruptChunksRef.current = 0;
      return;
    }
    const threshold = noiseMode === "noisy" ? 0.2 : 0.16;
    browserInterruptChunksRef.current =
      audioLevel > threshold ? browserInterruptChunksRef.current + 1 : 0;
    if (browserInterruptChunksRef.current < (noiseMode === "noisy" ? 8 : 6)) return;
    browserInterruptChunksRef.current = 0;
    stopSpeaking(true);
  }, [audioLevel, browserSpeaking, headphonesMode, isMuted, noiseMode, stopSpeaking]);

  // Escape key immediately interrupts active speech for effortless barge-in.
  useEffect(() => {
    if (!browserSpeaking) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        stopSpeaking(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [browserSpeaking, stopSpeaking]);

  useEffect(
    () => () => {
      speechQueueIdRef.current += 1;
      clearTtsTimers();
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      const id = activeSessionIdRef.current;
      if (id) {
        activeSessionIdRef.current = null;
        releaseSessionLeaseKeepalive(id);
      }
    },
    [clearTtsTimers],
  );

  const beginCall = async () => {
    setLocalError(null);
    setCapNotice(null);
    setStartAttemptPending(true);
    callWasActiveRef.current = false;
    micFailureRef.current = false;
    setIsStartingCall(true);
    try {
      if (!session) {
        // startRequested (set by loadSession) keeps the preparing state
        // bounded by the timeout effect below until the call connects.
        await loadSession(selectedLocale, true);
        return;
      }
      await startCall();
    } catch (callError) {
      const copy = startCallErrorCopy(callError, callWasActiveRef.current);
      abandonFailedStart();
      setLocalError(copy);
    } finally {
      setIsStartingCall(false);
    }
  };

  const finishCall = () => {
    const id = activeSessionIdRef.current;
    setStartAttemptPending(false);
    callWasActiveRef.current = false;
    micFailureRef.current = false;
    stopSpeaking(false);
    endCall();
    if (id) releaseSessionLeaseKeepalive(id);
    forgetVoiceSessionId(userIdRef.current);
    setSession(null);
    setRemainingSeconds(null);
    setStartRequested(false);
    setIsStartingCall(false);
  };

  // Explicit new-conversation action: the SDK has no transcript-clear API,
  // so hide the current live segment by offset and drop frozen turns.
  // If a session is active it must also END: the worker retains its
  // conversation context for the life of the call (including the repeat
  // fast path), so merely hiding turns would let the next question — or
  // "repeat that" — recover the cleared exchange. Ending the call wipes
  // the worker-side context; the next start mints fresh with no resume
  // seed because the visible history is now empty.
  const clearConversation = () => {
    setPastTurns([]);
    setSegmentHiddenCount(transcript.length);
    setSettledAssistantKey(null);
    lastSpokenRef.current = null;
    if (connectedRef.current || activeSessionIdRef.current) finishCall();
    else {
      // Reload-dropped lease this client no longer holds in memory:
      // release the persisted id server-side so the next mint is clean.
      const priorId = readPriorVoiceSessionId(userId);
      if (priorId) releaseSessionLeaseKeepalive(priorId);
    }
    forgetVoiceSessionId(userId);
    if (!userId) return;
    try {
      window.localStorage.removeItem(`${VOICE_TURNS_STORAGE_PREFIX}${userId}`);
    } catch {
      /* storage unavailable */
    }
  };

  const submitText = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextText = text.trim();
    if (!nextText || !connected) return;
    if (browserSpeaking) stopSpeaking(true);
    sendText(nextText);
    setText("");
  };

  const replayLast = () => {
    const last = lastSpokenRef.current;
    if (!last) return;
    speakChunks(last.text, last.locale);
  };

  const effectiveStatus: VoiceStatus = browserSpeaking ? "speaking" : status;
  const active = effectiveStatus !== "idle";
  const currentState = stateCopy[effectiveStatus];
  const displayError =
    localError ||
    describeSdkError(error, callWasActiveRef.current) ||
    outputDeviceError ||
    sessionError;
  const isPreparing = isLoadingSession || startRequested || isStartingCall;

  // Bound the "Preparing private session" state: an unanswered microphone
  // prompt or a stalled connection must surface actionable copy instead of
  // hanging. The SDK swallows getUserMedia/start failures (startCall still
  // resolves), so the bound runs on the start attempt — not just the
  // preparing flags — until the call actually becomes active. endCall()
  // also abandons any late mic grant in the SDK.
  useEffect(() => {
    if (!(isPreparing || startAttemptPending) || active) return;
    const timer = window.setTimeout(() => {
      setLocalError((prev) => prev ?? MIC_UNAVAILABLE_COPY);
      abandonFailedStart();
    }, PREPARING_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [abandonFailedStart, active, isPreparing, startAttemptPending]);

  // A late successful start supersedes the preparing-timeout notice.
  useEffect(() => {
    if (active) {
      callWasActiveRef.current = true;
      setStartAttemptPending(false);
      setLocalError((prev) => (prev === MIC_UNAVAILABLE_COPY ? null : prev));
    }
  }, [active]);

  // The SDK clears its microphone-denied error when the server acks
  // "listening" (the ack precedes the local mic result), so a dead mic can
  // show Listening and then silently revert to Ready. Remember the mic
  // failure and surface the guidance when the call falls back to idle.
  useEffect(() => {
    if (error && MIC_DENIED_RE.test(error)) micFailureRef.current = true;
  }, [error]);

  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;
    if (wasActive && !active && micFailureRef.current && !capNotice) {
      abandonFailedStart();
      setLocalError(MIC_UNAVAILABLE_COPY);
    }
  }, [abandonFailedStart, active, capNotice]);
  const selectedLanguage =
    VOICE_LANGUAGES.find((language) => language.locale === selectedLocale) ?? VOICE_LANGUAGES[0];

  return (
    <section
      className="mx-auto h-full w-full max-w-[1500px] p-2 sm:p-3 lg:p-4"
      aria-labelledby="voice-agent-title"
    >
      <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)_auto_auto] overflow-hidden rounded-2xl border border-brand-line bg-card">
        <header className="border-b border-brand-line bg-card px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-brand-teal">
                Secure patient voice
              </div>
              <h1
                id="voice-agent-title"
                className="truncate text-xl font-semibold tracking-tight text-brand-pine sm:text-2xl"
              >
                Talk through your health record
              </h1>
              <p className="mt-1 hidden text-xs text-brand-muted lg:block">
                Ask about saved reports, lab trends, medications, or upcoming visits.
              </p>
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 sm:flex-initial">
              <label className="flex min-w-0 items-center gap-2 text-xs font-medium text-brand-ink-soft">
                <Languages className="hidden h-4 w-4 text-brand-teal sm:block" aria-hidden="true" />
                <span className="sr-only">Spoken language</span>
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${deviceVoiceAvailable === null ? "bg-brand-line" : deviceVoiceAvailable ? "bg-emerald-500" : "bg-rose-500"}`}
                  title={
                    deviceVoiceAvailable === null
                      ? "Checking installed device voices…"
                      : deviceVoiceAvailable
                        ? "A device voice is installed for this language"
                        : "No device voice installed — transcript still works"
                  }
                  aria-hidden="true"
                />
                <Select
                  value={selectedLocale}
                  onValueChange={(value) => {
                    localeUserSelectedRef.current = true;
                    setSelectedLocale(value as VoiceLocale);
                    setSession(null);
                    setRemainingSeconds(null);
                    setSessionError(null);
                  }}
                  disabled={active || isLoadingSession}
                >
                  <SelectTrigger
                    aria-label="Spoken language"
                    size="sm"
                    className="w-[9.5rem] border-brand-line bg-card sm:w-[13rem]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {VOICE_LANGUAGES.map((language) => (
                      <SelectItem key={language.locale} value={language.locale}>
                        {language.label} · {language.nativeLabel}
                        {voiceSupport && !voiceSupport[language.locale] ? " · no device voice" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-brand-ink-soft">
                <Wind className="hidden h-4 w-4 text-brand-muted sm:block" aria-hidden="true" />
                <span className="sr-only">Room noise</span>
                <Select
                  value={noiseMode}
                  onValueChange={(value) => setNoiseMode(value as "standard" | "noisy")}
                  disabled={active || isLoadingSession}
                >
                  <SelectTrigger
                    aria-label="Room noise"
                    size="sm"
                    className="w-[6.5rem] border-brand-line bg-card sm:w-[8.5rem]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">Standard</SelectItem>
                    <SelectItem value="noisy">Noisy room</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <Button
                type="button"
                size="sm"
                variant={headphonesMode ? "default" : "outline"}
                className={
                  headphonesMode
                    ? "h-8 rounded-md bg-brand-teal px-2.5 text-white hover:bg-brand-teal-deep"
                    : "h-8 rounded-md border-brand-line px-2.5 text-brand-ink-soft"
                }
                aria-pressed={headphonesMode}
                onClick={() => setHeadphonesMode((prev) => !prev)}
                title="When wearing headphones, keeps mic open during speech so you can interrupt with your voice"
              >
                <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Headphones</span>
              </Button>
              <div className="hidden items-center gap-2 border-l border-brand-line pl-3 font-mono text-[10px] uppercase tracking-wide text-brand-muted xl:flex">
                <span
                  className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-500" : "bg-brand-line"}`}
                  aria-hidden="true"
                />
                {connected ? "Connected" : "Not connected"}
                {connected && remainingSeconds !== null && (
                  <span className="ml-1 text-brand-teal-deep">
                    · {formatCountdown(remainingSeconds)}
                  </span>
                )}
              </div>
            </div>
          </div>
        </header>

        <div className="grid min-h-0 grid-rows-[minmax(190px,0.8fr)_minmax(170px,1.2fr)] md:grid-cols-[minmax(280px,0.82fr)_minmax(360px,1.18fr)] md:grid-rows-1">
          <div className="flex min-h-0 flex-col items-center justify-center overflow-hidden border-b border-brand-line bg-brand-paper px-4 py-3 md:border-b-0 md:border-r sm:px-6">
            <div className="flex flex-col items-center text-center">
              <div
                className={`relative grid h-28 w-28 place-items-center rounded-full border sm:h-32 sm:w-32 lg:h-40 lg:w-40 ${
                  active ? "border-brand-teal bg-card" : "border-brand-line bg-card"
                }`}
                aria-label={`${currentState.label}. Microphone level ${Math.round(audioLevel * 100)} percent.`}
              >
                <div className="relative flex h-16 w-16 items-center justify-center gap-0.5 rounded-full bg-brand-pine px-3 sm:h-20 sm:w-20 sm:gap-1 sm:px-4 lg:h-24 lg:w-24">
                  {waveform.map((scale, index) => {
                    const liveHeight = active
                      ? Math.max(10, 14 + audioLevel * 38 * scale)
                      : 10 + scale * 12;
                    return (
                      <span
                        key={index}
                        className={`w-0.5 rounded-full bg-brand-mint transition-[height] duration-100 motion-reduce:transition-none sm:w-1 ${
                          effectiveStatus === "thinking" ? "motion-safe:animate-pulse" : ""
                        }`}
                        style={{ height: `${liveHeight}px`, transitionDelay: `${index * 16}ms` }}
                        aria-hidden="true"
                      />
                    );
                  })}
                </div>
                <span className="absolute -bottom-3 border border-brand-line bg-card px-2.5 py-1 font-mono text-[9px] font-semibold uppercase tracking-widest text-brand-teal-deep">
                  {effectiveStatus}
                </span>
              </div>

              <h2
                className="mt-5 text-base font-semibold text-brand-pine sm:text-lg"
                aria-live="polite"
              >
                {currentState.label}
              </h2>
              <p className="mt-0.5 hidden max-w-sm text-xs leading-5 text-brand-muted sm:block">
                {currentState.detail}
              </p>

              <div className="mt-3 flex flex-wrap justify-center gap-2 sm:mt-4">
                {!active ? (
                  <Button
                    className="h-10 rounded-md bg-brand-pine px-5 text-white hover:bg-brand-teal-deep"
                    onClick={() => void beginCall()}
                    disabled={isPreparing}
                  >
                    {isPreparing ? <LoaderCircle className="animate-spin" /> : <Mic />}
                    {isPreparing ? "Preparing private session" : "Start voice conversation"}
                  </Button>
                ) : (
                  <>
                    {browserSpeaking && (
                      <Button
                        variant="outline"
                        className="h-10 rounded-md border-brand-teal px-4 text-brand-teal-deep"
                        onClick={() => stopSpeaking(true)}
                      >
                        <Square className="h-3.5 w-3.5" /> Stop speaking
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      className="h-10 rounded-md border-brand-line px-4"
                      onClick={toggleMute}
                      aria-pressed={isMuted}
                    >
                      {isMuted ? <MicOff /> : <Mic />}
                      {isMuted ? "Unmute" : "Mute"}
                    </Button>
                    {lastSpokenRef.current && !browserSpeaking && (
                      <Button
                        variant="outline"
                        className="h-10 rounded-md border-brand-line px-3"
                        onClick={replayLast}
                        aria-label="Repeat last spoken reply"
                      >
                        <RotateCcw className="h-4 w-4" /> Repeat
                      </Button>
                    )}
                    <Button
                      className="h-10 rounded-md bg-brand-pine px-4 text-white hover:bg-brand-teal-deep"
                      onClick={finishCall}
                    >
                      <CircleStop /> End session
                    </Button>
                  </>
                )}
              </div>

              {isMuted && active && !mutedForTtsRef.current && (
                <p
                  className="mt-2 flex items-center gap-2 text-xs font-medium text-amber-700"
                  role="status"
                >
                  <MicOff className="h-4 w-4" /> Your microphone is muted
                </p>
              )}
              {deviceVoiceAvailable === false && (
                <p className="mt-2 max-w-sm text-[11px] leading-4 text-amber-700" role="status">
                  No {selectedLanguage.label} device voice is installed. The transcript still works.
                </p>
              )}
            </div>
          </div>

          <div className="flex min-h-0 flex-col bg-card">
            <div className="flex items-center justify-between border-b border-brand-line px-4 py-2.5 sm:px-5">
              <div>
                <h2 className="text-sm font-semibold text-brand-pine">Conversation</h2>
                <p className="hidden text-[11px] text-brand-muted sm:block">
                  Voice and typed questions appear here.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {displayTurns.length > 0 && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs text-brand-teal hover:underline"
                    onClick={clearConversation}
                  >
                    <RefreshCw className="h-3 w-3" /> Clear
                  </button>
                )}
                <Volume2
                  className={`h-4 w-4 ${effectiveStatus === "speaking" ? "text-brand-teal" : "text-brand-line"}`}
                  aria-hidden="true"
                />
              </div>
            </div>

            <ScrollArea
              className="min-h-0 flex-1 px-4 py-3 sm:px-5"
              aria-label="Voice agent transcript"
              role="log"
              aria-live="polite"
            >
              {displayTurns.length === 0 && !interimTranscript ? (
                <div className="grid h-full min-h-28 place-items-center text-center">
                  <div className="max-w-xs">
                    <Bot className="mx-auto h-6 w-6 text-brand-muted" aria-hidden="true" />
                    <p className="mt-2 text-sm font-medium text-brand-ink-soft">No messages yet</p>
                    <p className="mt-1 text-xs leading-5 text-brand-muted">
                      Try “Explain my latest lab results simply.”
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {displayTurns.map((message, index) => {
                    const fromPatient = message.role === "user";
                    return (
                      <div
                        key={`${message.timestamp}-${index}`}
                        className={`flex ${fromPatient ? "justify-end" : "justify-start"}`}
                      >
                        <div
                          lang={session?.locale ?? selectedLocale}
                          className={`max-w-[88%] rounded-lg px-3 py-2 text-sm leading-5 ${
                            fromPatient
                              ? "rounded-br-sm bg-brand-teal-deep text-white"
                              : "rounded-bl-sm border border-brand-line bg-brand-paper text-brand-ink-soft"
                          }`}
                        >
                          <p
                            className={`mb-1 font-mono text-[9px] font-semibold uppercase tracking-widest ${fromPatient ? "text-brand-mint" : "text-brand-teal"}`}
                          >
                            {fromPatient ? "You" : "MediClarity AI"}
                          </p>
                          {message.text}
                        </div>
                      </div>
                    );
                  })}
                  {interimTranscript && (
                    <div className="flex justify-end" aria-live="off">
                      <div className="max-w-[88%] rounded-lg rounded-br-sm border border-dashed border-brand-teal bg-brand-mint px-3 py-2 text-sm italic text-brand-pine">
                        <p className="mb-1 font-mono text-[9px] font-semibold uppercase tracking-widest text-brand-teal">
                          Hearing now
                        </p>
                        {interimTranscript}
                      </div>
                    </div>
                  )}
                  <div ref={transcriptEndRef} />
                </div>
              )}
            </ScrollArea>

            <form onSubmit={submitText} className="border-t border-brand-line bg-brand-paper p-3">
              <label htmlFor="voice-text-fallback" className="sr-only">
                Type a question for the voice assistant
              </label>
              <div className="flex gap-2">
                <input
                  id="voice-text-fallback"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder={
                    connected ? "Type instead of speaking…" : "Connect to type a question"
                  }
                  disabled={!connected}
                  maxLength={1_000}
                  className="min-w-0 flex-1 rounded-md border border-brand-line bg-card px-3 py-2 text-sm outline-none transition focus:border-brand-teal focus:ring-2 focus:ring-brand-mint disabled:bg-muted"
                />
                <Button
                  type="submit"
                  size="icon"
                  className="rounded-md bg-brand-pine hover:bg-brand-teal-deep"
                  disabled={!connected || !text.trim()}
                  aria-label="Send typed question"
                >
                  <Send />
                </Button>
              </div>
            </form>
          </div>
        </div>

        {(displayError || capNotice || reconnectNotice) && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-xs ${displayError ? "border-rose-200 bg-rose-50 text-rose-900" : capNotice ? "border-amber-200 bg-amber-50 text-amber-900" : "border-sky-200 bg-sky-50 text-sky-900"}`}
            role="status"
          >
            <span className="flex items-center gap-2">
              {displayError || capNotice ? (
                <AlertCircle className="h-4 w-4" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              {displayError || capNotice || "The secure voice channel reconnected."}
            </span>
            {(displayError || capNotice) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="bg-card"
                onClick={() => void loadSession(selectedLocale, true)}
              >
                <RefreshCw /> {capNotice ? "Start new session" : "Try again"}
              </Button>
            )}
          </div>
        )}

        <footer className="grid grid-cols-2 border-t border-brand-line bg-brand-paper text-[10px] leading-4 text-brand-muted sm:text-[11px]">
          <div className="flex gap-2 border-r border-brand-line px-3 py-2 sm:px-4">
            <HeartPulse
              className="mt-0.5 hidden h-3.5 w-3.5 shrink-0 text-brand-teal sm:block"
              aria-hidden="true"
            />
            <p>
              <strong className="text-brand-pine">Information only.</strong> This AI does not
              replace a doctor or diagnosis.
            </p>
          </div>
          <div className="flex gap-2 px-3 py-2 sm:px-4">
            <ShieldAlert
              className="mt-0.5 hidden h-3.5 w-3.5 shrink-0 text-rose-700 sm:block"
              aria-hidden="true"
            />
            <p>
              <strong className="text-brand-pine">Not for emergencies.</strong> Call 112 (India) or
              local emergency services for immediate danger.
            </p>
          </div>
        </footer>
      </div>
    </section>
  );
}
