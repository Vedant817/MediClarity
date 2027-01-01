"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  CameraOff,
  LoaderCircle,
  Mic,
  MicOff,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  SwitchCamera,
  Volume2,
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
import AiDisclaimer from "@/components/AiDisclaimer";
import { useSessionIdentity } from "@/components/SessionIdentity";
import { VOICE_LANGUAGES, isVoiceLocale, type VoiceLocale } from "@/config/voice-languages";
import { speechWatchdogMs, splitSpeechChunks } from "@/lib/speech-timing";

type Turn = {
  id: string;
  role: "user" | "assistant";
  text: string;
  hasImage?: boolean;
  /** V03 provenance: when the attached frame was captured (epoch ms). */
  frameCapturedAt?: number;
  /** V03 provenance: camera facing the frame was captured from. */
  frameFacing?: "environment" | "user";
  emergency?: boolean;
};

type ErrorState = {
  message: string;
  code?: string;
  status?: number;
};

type BrowserSpeechRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
};

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const MAX_FRAME_DIM = 768;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 35_000;

// Device-local only: turns live in this browser's localStorage (never
// server-stored state), keyed by signed-in user id, capped, and cleared on
// Clear / sign-out. Restored turns feed the per-request history slice below
// (turnsRef), so reload/navigation no longer drops conversation context.
const LIVE_TURNS_STORAGE_PREFIX = "mediclarity-live-turns:";
const MAX_STORED_TURNS = 50;
const MAX_STORED_TURN_TEXT = 500;

function parseStoredLiveTurns(raw: string | null): Turn[] | null {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const turns: Turn[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Record<string, unknown>;
    if (
      typeof candidate.id !== "string" ||
      !candidate.id ||
      (candidate.role !== "user" && candidate.role !== "assistant") ||
      typeof candidate.text !== "string" ||
      !candidate.text
    ) {
      continue;
    }
    turns.push({
      id: candidate.id,
      role: candidate.role,
      text: candidate.text.slice(0, MAX_STORED_TURN_TEXT),
      ...(candidate.hasImage === true ? { hasImage: true } : {}),
      ...(typeof candidate.frameCapturedAt === "number" &&
      Number.isFinite(candidate.frameCapturedAt)
        ? { frameCapturedAt: candidate.frameCapturedAt }
        : {}),
      ...(candidate.frameFacing === "environment" || candidate.frameFacing === "user"
        ? { frameFacing: candidate.frameFacing }
        : {}),
      ...(candidate.emergency === true ? { emergency: true } : {}),
    });
  }
  return turns.slice(-MAX_STORED_TURNS);
}

export default function LiveCameraVoice() {
  const [cameraOn, setCameraOn] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [frameFlash, setFrameFlash] = useState(false);
  const [locale, setLocale] = useState<VoiceLocale>("en-IN");
  const [liveMode, setLiveMode] = useState(false);
  const [listening, setListening] = useState(false);
  const [recordingClip, setRecordingClip] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [typed, setTyped] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  // Server-derived identity (ADR-0028 mirrors Clerk's user shape); absent
  // user id means persistence is skipped entirely.
  const { user } = useSessionIdentity();
  const userId = user?.id ?? null;
  const [hydratedUserId, setHydratedUserId] = useState<string | null>(null);
  const [error, setError] = useState<ErrorState | null>(null);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [mediaRecorderSupported, setMediaRecorderSupported] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameMetaRef = useRef<{ capturedAt: number; facing: "environment" | "user" } | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const liveModeRef = useRef(false);
  const thinkingRef = useRef(false);
  const speakingRef = useRef(false);
  const speechGenRef = useRef(0);
  const cameraReqRef = useRef(0);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const timersRef = useRef<Set<number>>(new Set());
  const networkErrorsRef = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const turnsRef = useRef<Turn[]>([]);

  turnsRef.current = turns;
  const hasEmergencyTurn = turns.some((t) => t.emergency);

  // Restore this user's stored turns once; the hydrated flag gates saving
  // until the restore render lands, so the initial [] can never wipe storage.
  useEffect(() => {
    if (!userId) return;
    const key = `${LIVE_TURNS_STORAGE_PREFIX}${userId}`;
    let restored: Turn[] = [];
    try {
      const parsed = parseStoredLiveTurns(window.localStorage.getItem(key));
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
    setTurns(restored);
    setHydratedUserId(userId);
  }, [userId]);

  useEffect(() => {
    if (!userId || hydratedUserId !== userId) return;
    const key = `${LIVE_TURNS_STORAGE_PREFIX}${userId}`;
    try {
      if (turns.length === 0) {
        window.localStorage.removeItem(key);
        return;
      }
      window.localStorage.setItem(
        key,
        JSON.stringify(
          turns
            .slice(-MAX_STORED_TURNS)
            .map((turn) => ({ ...turn, text: turn.text.slice(0, MAX_STORED_TURN_TEXT) })),
        ),
      );
    } catch {
      /* device-local persistence is best-effort */
    }
  }, [hydratedUserId, turns, userId]);

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      if (mountedRef.current) fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const clearAllTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current.clear();
  }, []);

  useEffect(() => {
    setSpeechSupported(getSpeechRecognitionCtor() !== null);
    setMediaRecorderSupported(
      typeof window !== "undefined" &&
        typeof MediaRecorder !== "undefined" &&
        Boolean(navigator.mediaDevices?.getUserMedia),
    );
    // Sync initial locale from saved user preferences when available.
    const ctrl = new AbortController();
    fetch("/api/settings", { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { locale?: string } | null) => {
        if (mountedRef.current && data?.locale && isVoiceLocale(data.locale)) {
          setLocale(data.locale);
        }
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [turns, interimText, thinking, error]);

  const stopCamera = useCallback(() => {
    frameMetaRef.current = null;
    cameraReqRef.current += 1;
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (mountedRef.current) setCameraOn(false);
  }, []);

  const startCamera = useCallback(
    async (nextFacing: "environment" | "user" = facing) => {
      setCameraError(null);
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setCameraError("Camera access is not available in this browser.");
        return;
      }
      stopCamera();
      const reqId = ++cameraReqRef.current;
      try {
        // Bounded start (wave-1 strong QA W26): a permission prompt that
        // never resolves left "Enable camera" looking like a silent no-op.
        // On timeout the request is invalidated — and cleanup is attached
        // to the media promise itself (Codex P1 on PR #48): if permission
        // is granted AFTER the timeout wins the race, the await never
        // resumes at the stale guard below, so the late stream's tracks
        // are stopped here instead of leaking an untracked camera.
        let startTimedOut = false;
        const mediaPromise = navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: nextFacing },
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
        });
        mediaPromise.then(
          (lateStream) => {
            if (startTimedOut) lateStream.getTracks().forEach((track) => track.stop());
          },
          () => undefined,
        );
        const stream = await Promise.race([
          mediaPromise,
          new Promise<never>((_, reject) => {
            window.setTimeout(() => {
              startTimedOut = true;
              reject(new Error("camera-start-timeout"));
            }, 8_000);
          }),
        ]);
        // Prevent hardware camera LED leaks if user stopped or unmounted during permission prompt.
        if (!mountedRef.current || reqId !== cameraReqRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        setCameraOn(true);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
      } catch (err) {
        if (!mountedRef.current || reqId !== cameraReqRef.current) return;
        const msg = err instanceof Error ? err.message : "";
        if (msg === "camera-start-timeout") {
          cameraReqRef.current += 1;
          setCameraError(
            "Camera is taking too long to start — check for a permission prompt, or ask by typing below.",
          );
          return;
        }
        setCameraError(
          /permission|denied|notallowed/i.test(msg)
            ? "Camera permission is blocked. Allow camera access in browser settings and try again."
            : "Could not start the camera on this device. You can still ask questions by voice or text.",
        );
      }
    },
    [facing, stopCamera],
  );

  // Attach stream if <video> mounted right after setCameraOn(true).
  useEffect(() => {
    if (
      cameraOn &&
      videoRef.current &&
      streamRef.current &&
      videoRef.current.srcObject !== streamRef.current
    ) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => undefined);
    }
  }, [cameraOn]);

  const captureFrame = useCallback((): string | undefined => {
    const video = videoRef.current;
    if (!cameraOn || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      return undefined;
    }
    const canvas = canvasRef.current ?? document.createElement("canvas");
    canvasRef.current = canvas;
    const scale = Math.min(1, MAX_FRAME_DIM / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
    // V03: bind provenance to the exact frame this turn will send.
    frameMetaRef.current = { capturedAt: Date.now(), facing };
    setFrameFlash(true);
    scheduleTimer(() => setFrameFlash(false), 700);
    return dataUrl;
  }, [cameraOn, facing, scheduleTimer]);

  const stopClipRecording = useCallback(() => {
    const mr = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (mr && mr.state !== "inactive") {
      try {
        mr.stop();
      } catch {
        /* ignore */
      }
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (mountedRef.current) setRecordingClip(false);
  }, []);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onend = null;
      rec.onerror = null;
      try {
        rec.stop();
      } catch {
        /* Already stopped. */
      }
    }
    if (mountedRef.current) {
      setListening(false);
      setInterimText("");
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speechGenRef.current += 1;
    speakingRef.current = false;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (mountedRef.current) setSpeaking(false);
  }, []);

  const startListeningRef = useRef<() => void>(() => undefined);

  const speakReply = useCallback(
    (text: string, onDone?: () => void) => {
      const cleaned = text.trim();
      if (!cleaned || typeof window === "undefined" || !("speechSynthesis" in window)) {
        onDone?.();
        return;
      }
      const chunks = splitSpeechChunks(cleaned.slice(0, 4_000));
      if (chunks.length === 0) {
        onDone?.();
        return;
      }
      const gen = ++speechGenRef.current;
      window.speechSynthesis.cancel();
      speakingRef.current = true;
      setSpeaking(true);

      const voices = window.speechSynthesis.getVoices();
      const lower = locale.toLowerCase();
      const base = lower.split("-")[0];
      const match =
        voices.find((v) => v.lang.toLowerCase() === lower) ??
        voices.find((v) => v.lang.toLowerCase().split("-")[0] === base) ??
        null;

      const playIndex = (index: number) => {
        if (!mountedRef.current || gen !== speechGenRef.current) return;
        if (index >= chunks.length) {
          speakingRef.current = false;
          setSpeaking(false);
          onDone?.();
          return;
        }
        const chunk = chunks[index];
        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.lang = locale;
        utterance.rate = 1.02;
        if (match) utterance.voice = match;
        let finished = false;
        const advance = () => {
          if (finished || gen !== speechGenRef.current) return;
          finished = true;
          playIndex(index + 1);
        };
        utterance.onend = advance;
        utterance.onerror = advance;
        window.speechSynthesis.speak(utterance);
        scheduleTimer(() => {
          if (finished || gen !== speechGenRef.current) return;
          window.speechSynthesis.cancel();
          advance();
        }, speechWatchdogMs(chunk));
      };

      playIndex(0);
    },
    [locale, scheduleTimer],
  );

  const askTurn = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || thinkingRef.current) return;
      stopListening();
      stopSpeaking();
      setError(null);
      const imageDataUrl = captureFrame();
      const hasImage = Boolean(imageDataUrl);
      const history = turnsRef.current.slice(-6).map((t) => ({
        role: t.role,
        content: t.text.slice(0, 500),
      }));
      const userTurn: Turn = {
        id: `${Date.now()}-u`,
        role: "user",
        text: question,
        hasImage,
        frameCapturedAt: frameMetaRef.current?.capturedAt,
        frameFacing: frameMetaRef.current?.facing,
      };
      setTurns((prev) => [...prev, userTurn]);
      thinkingRef.current = true;
      setThinking(true);

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      let timedOut = false;
      const timeoutId = window.setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, REQUEST_TIMEOUT_MS);

      try {
        const response = await fetch("/api/voice/vision", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          signal: ctrl.signal,
          body: JSON.stringify({
            question,
            imageBase64: imageDataUrl,
            locale,
            history,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          reply?: string;
          error?: string;
          code?: string;
          emergency?: boolean;
        };
        if (!mountedRef.current || ctrl.signal.aborted) return;
        if (!response.ok || typeof data.reply !== "string") {
          const message =
            response.status === 404 && data.error === "feature_disabled"
              ? "Live Camera + Voice is currently disabled by the operator."
              : data.error || "Could not get an answer right now.";
          setError({ message, code: data.code, status: response.status });
          thinkingRef.current = false;
          setThinking(false);
          liveModeRef.current = false;
          setLiveMode(false);
          return;
        }
        if (data.emergency) {
          liveModeRef.current = false;
          setLiveMode(false);
        }
        const assistantTurn: Turn = {
          id: `${Date.now()}-a`,
          role: "assistant",
          text: data.reply,
          emergency: Boolean(data.emergency),
        };
        setTurns((prev) => [...prev, assistantTurn]);
        thinkingRef.current = false;
        setThinking(false);
        speakReply(data.reply, () => {
          if (
            !data.emergency &&
            liveModeRef.current &&
            !thinkingRef.current &&
            !speakingRef.current
          ) {
            scheduleTimer(() => {
              if (liveModeRef.current && !thinkingRef.current && !speakingRef.current) {
                startListeningRef.current();
              }
            }, 300);
          }
        });
      } catch (err) {
        if (!mountedRef.current) return;
        if (err instanceof Error && err.name === "AbortError") {
          if (!timedOut) return;
          setError({
            message: "The request took too long. Please try again.",
          });
          thinkingRef.current = false;
          setThinking(false);
          liveModeRef.current = false;
          setLiveMode(false);
          return;
        }
        // Never surface the raw fetch TypeError ("Failed to fetch") in the
        // transcript: a dropped connection gets actionable retry copy.
        const isNetworkError =
          err instanceof TypeError ||
          /failed to fetch|networkerror|load failed/i.test(err instanceof Error ? err.message : "");
        const msg = isNetworkError
          ? "Couldn't reach MediClarity. Check your connection, then try again."
          : err instanceof Error
            ? err.message
            : "Could not reach MediClarity.";
        setError({ message: msg });
        thinkingRef.current = false;
        setThinking(false);
        liveModeRef.current = false;
        setLiveMode(false);
      } finally {
        window.clearTimeout(timeoutId);
        if (abortRef.current === ctrl) abortRef.current = null;
      }
    },
    [captureFrame, locale, scheduleTimer, speakReply, stopListening, stopSpeaking],
  );

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor || thinkingRef.current || speakingRef.current) return;
    stopListening();
    setError(null);
    const rec = new Ctor();
    rec.lang = locale;
    rec.continuous = false;
    rec.interimResults = true;
    let latestTranscript = "";
    let fatalError = false;
    rec.onresult = (event) => {
      // Rebuild from 0..length-1 to avoid Android Chrome cumulative duplication.
      let finals = "";
      let interims = "";
      for (let i = 0; i < event.results.length; i += 1) {
        const res = event.results[i];
        const chunk = res?.[0]?.transcript ?? "";
        if (res?.isFinal) finals += `${chunk} `;
        else interims += chunk;
      }
      latestTranscript = `${finals}${interims}`.trim();
      setInterimText(latestTranscript);
    };
    rec.onerror = (ev) => {
      const code = ev?.error ?? "";
      if (code === "not-allowed" || code === "service-not-allowed") {
        fatalError = true;
        liveModeRef.current = false;
        setLiveMode(false);
        setError({
          message: "Microphone access is blocked. Allow microphone permission or type below.",
        });
      } else if (code === "audio-capture" || code === "language-not-supported") {
        fatalError = true;
        liveModeRef.current = false;
        setLiveMode(false);
        setError({
          message:
            code === "audio-capture"
              ? "No working microphone was detected. Check your audio input or type below."
              : "Voice recognition isn't available for this language in your browser. Try typing or another language.",
        });
      } else if (code === "network") {
        networkErrorsRef.current += 1;
        if (networkErrorsRef.current >= 2) {
          fatalError = true;
          liveModeRef.current = false;
          setLiveMode(false);
          setError({
            message: "Voice recognition lost network access. You can type your question below.",
          });
        }
      } else if (code && code !== "no-speech" && code !== "aborted") {
        setError({ message: "Could not hear clearly. Tap the microphone or type your question." });
      }
    };
    rec.onend = () => {
      recognitionRef.current = null;
      setListening(false);
      const captured = latestTranscript.trim();
      setInterimText("");
      if (captured) {
        networkErrorsRef.current = 0;
        void askTurn(captured);
      } else if (
        !fatalError &&
        liveModeRef.current &&
        !thinkingRef.current &&
        !speakingRef.current
      ) {
        scheduleTimer(() => {
          if (liveModeRef.current && !thinkingRef.current && !speakingRef.current) {
            startListeningRef.current();
          }
        }, 400);
      }
    };
    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
      liveModeRef.current = false;
      setLiveMode(false);
    }
  }, [askTurn, locale, scheduleTimer, stopListening]);

  startListeningRef.current = startListening;

  // Fallback short-clip MediaRecorder -> /api/voice/transcribe for browsers without SpeechRecognition (Firefox / iOS Safari).
  const toggleClipRecorder = useCallback(async () => {
    if (thinkingRef.current || speakingRef.current) return;
    if (recordingClip) {
      const mr = mediaRecorderRef.current;
      if (mr && mr.state !== "inactive") mr.stop();
      return;
    }
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      mediaStreamRef.current = stream;
      recordedChunksRef.current = [];
      const mr = new MediaRecorder(stream);
      mediaRecorderRef.current = mr;
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        if (!mountedRef.current) return;
        setRecordingClip(false);
        const blob = new Blob(recordedChunksRef.current, { type: mr.mimeType || "audio/webm" });
        recordedChunksRef.current = [];
        if (blob.size === 0) return;
        if (blob.size > MAX_AUDIO_BYTES) {
          setError({
            message: "Audio clip is too large (max 2 MB). Try a shorter question or type below.",
          });
          return;
        }
        thinkingRef.current = true;
        setThinking(true);
        abortRef.current?.abort();
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        let timedOut = false;
        const timeoutId = window.setTimeout(() => {
          timedOut = true;
          ctrl.abort();
        }, REQUEST_TIMEOUT_MS);
        try {
          const fd = new FormData();
          fd.append("file", blob, "clip.webm");
          fd.append("locale", locale);
          const res = await fetch("/api/voice/transcribe", {
            method: "POST",
            credentials: "same-origin",
            signal: ctrl.signal,
            body: fd,
          });
          const data = (await res.json().catch(() => ({}))) as {
            transcript?: string;
            error?: string;
            code?: string;
          };
          if (!mountedRef.current || ctrl.signal.aborted) return;
          thinkingRef.current = false;
          setThinking(false);
          if (!res.ok) {
            if (res.status === 403 || res.status === 404) {
              stopCamera();
              liveModeRef.current = false;
              setLiveMode(false);
            }
            setError({
              message: data.error || "Could not transcribe audio. Try typing below.",
              code: data.code,
              status: res.status,
            });
            return;
          }
          window.clearTimeout(timeoutId);
          if (abortRef.current === ctrl) abortRef.current = null;
          if (data.transcript?.trim()) {
            await askTurn(data.transcript);
          } else {
            setError({ message: "No speech detected. Try again or type your question below." });
          }
        } catch (err) {
          if (!mountedRef.current) return;
          if (err instanceof Error && err.name === "AbortError" && !timedOut) return;
          thinkingRef.current = false;
          setThinking(false);
          setError({
            message: timedOut
              ? "Audio transcription took too long. Try a shorter clip or type below."
              : "Could not upload audio clip. Check your connection or type below.",
          });
        } finally {
          window.clearTimeout(timeoutId);
          if (abortRef.current === ctrl) abortRef.current = null;
        }
      };
      mr.start();
      setRecordingClip(true);
      scheduleTimer(() => {
        if (mediaRecorderRef.current?.state === "recording") {
          mediaRecorderRef.current.stop();
        }
      }, 30_000);
    } catch {
      setError({
        message: "Microphone access is blocked. Allow microphone permission or type below.",
      });
    }
  }, [askTurn, locale, recordingClip, scheduleTimer, stopCamera]);

  // Stop camera hardware tracks immediately when the tab becomes hidden.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) stopCamera();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [stopCamera]);

  // Escape stops speech or listening immediately for effortless barge-in.
  useEffect(() => {
    if (!speaking && !listening) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (speakingRef.current) stopSpeaking();
        if (listening) {
          liveModeRef.current = false;
          setLiveMode(false);
          stopListening();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listening, speaking, stopListening, stopSpeaking]);

  // Guaranteed cleanup: stop camera tracks, mic, clip recorder, requests, timers, and TTS on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      liveModeRef.current = false;
      thinkingRef.current = false;
      speakingRef.current = false;
      abortRef.current?.abort();
      clearAllTimers();
      stopCamera();
      stopListening();
      stopClipRecording();
      stopSpeaking();
    };
  }, [clearAllTimers, stopCamera, stopClipRecording, stopListening, stopSpeaking]);

  const toggleLiveMode = async () => {
    if (liveModeRef.current) {
      liveModeRef.current = false;
      setLiveMode(false);
      clearAllTimers();
      stopListening();
      stopSpeaking();
      return;
    }
    setError(null);
    networkErrorsRef.current = 0;
    liveModeRef.current = true;
    setLiveMode(true);
    if (!cameraOn) {
      void startCamera(facing);
    }
    if (speechSupported) {
      startListening();
    } else if (mediaRecorderSupported) {
      setError({
        message:
          "Hands-free speech recognition isn't available here — tap the mic button to record a short clip or type below.",
      });
      liveModeRef.current = false;
      setLiveMode(false);
    } else {
      setError({
        message: "Voice input isn't supported in this browser — type below with your camera on.",
      });
      liveModeRef.current = false;
      setLiveMode(false);
    }
  };

  const flipCamera = () => {
    const next = facing === "environment" ? "user" : "environment";
    setFacing(next);
    if (cameraOn) void startCamera(next);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const q = typed.trim();
    if (!q || thinkingRef.current) return;
    setTyped("");
    void askTurn(q);
  };

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-y-auto rounded-2xl border border-brand-line bg-card md:overflow-hidden">
      <div
        className={
          hasEmergencyTurn
            ? "sticky top-0 z-20 border-b border-brand-line bg-card"
            : "border-b border-brand-line bg-card"
        }
      >
        <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-brand-teal">
              <span>Live camera + voice</span>
              {cameraOn && (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-[9px] text-white">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                  CAMERA LIVE
                </span>
              )}
            </div>
            <h1 className="truncate text-lg font-semibold text-brand-pine sm:text-xl">
              Show &amp; ask your record assistant
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={locale}
              onValueChange={(value) => setLocale(value as VoiceLocale)}
              disabled={liveMode || listening || recordingClip || thinking || speaking}
            >
              <SelectTrigger
                aria-label="Language"
                size="sm"
                className="w-[10rem] border-brand-line bg-card"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {VOICE_LANGUAGES.map((lang) => (
                  <SelectItem key={lang.locale} value={lang.locale}>
                    {lang.label} · {lang.nativeLabel}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              size="sm"
              variant={cameraOn ? "outline" : "default"}
              className={
                cameraOn
                  ? "border-brand-line"
                  : "bg-primary text-primary-foreground hover:bg-primary/90"
              }
              onClick={() => (cameraOn ? stopCamera() : void startCamera(facing))}
            >
              {cameraOn ? <CameraOff className="h-4 w-4" /> : <Camera className="h-4 w-4" />}
              {cameraOn ? "Camera off" : "Enable camera"}
            </Button>
            {cameraOn && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label="Switch front or back camera"
                onClick={flipCamera}
              >
                <SwitchCamera className="h-4 w-4" />
              </Button>
            )}
          </div>
        </header>
        {hasEmergencyTurn && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 border-t border-rose-800 bg-rose-700 px-4 py-2.5 text-sm text-white sm:px-5"
          >
            <span className="flex items-center gap-2 font-medium">
              <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              Possible emergency detected — live listening paused. Call 112 (India) or local
              emergency services now.
            </span>
            <a
              href="tel:112"
              className="inline-flex min-h-11 items-center rounded-md bg-white px-4 py-2 text-xs font-semibold text-[#9f1239] hover:bg-[#ffe4e6] sm:min-h-9"
            >
              Call 112
            </a>
          </div>
        )}
      </div>

      <div className="grid min-h-0 grid-rows-[minmax(180px,0.85fr)_minmax(180px,1.15fr)] md:grid-cols-[minmax(300px,0.95fr)_minmax(340px,1.05fr)] md:grid-rows-1">
        {/* Camera preview pane */}
        <div className="relative flex min-h-0 flex-col items-center justify-center overflow-hidden border-b border-brand-line bg-[#0b3d3a] md:border-b-0 md:border-r">
          {cameraOn ? (
            <>
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="h-full w-full object-contain"
              />
              {frameFlash && (
                <div
                  className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/25"
                  role="status"
                >
                  <span className="rounded-full bg-[#101b3f]/90 px-3 py-1 font-mono text-xs text-white">
                    Frame captured for this turn
                  </span>
                </div>
              )}
              <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className={
                    liveMode
                      ? "bg-rose-600 text-white hover:bg-rose-700"
                      : "bg-primary text-primary-foreground hover:bg-primary/90"
                  }
                  onClick={() => void toggleLiveMode()}
                >
                  {liveMode ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-4 w-4" />}
                  {liveMode ? "Stop live mode" : "Start hands-free"}
                </Button>
                {speechSupported && !liveMode && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="bg-card/95"
                    disabled={thinking || speaking}
                    onClick={() => (listening ? stopListening() : startListening())}
                  >
                    {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    {listening ? "Stop mic" : "Tap to speak"}
                  </Button>
                )}
                {speaking && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="bg-card/95"
                    onClick={stopSpeaking}
                  >
                    <Volume2 className="h-4 w-4" /> Stop speaking
                  </Button>
                )}
              </div>
            </>
          ) : (
            <div className="max-w-sm space-y-3 p-6 text-center text-white">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-white/25 bg-white/10">
                <Camera className="h-7 w-7" />
              </div>
              <h2 className="text-base font-semibold">Show a report, label, or meter</h2>
              <p className="text-xs leading-5 text-white/80">
                Your live preview stays on this device. Only a single EXIF-stripped compressed frame
                is sent when you ask a question — video is never recorded or stored. Under hosted
                pre-release mode, that single frame is processed transiently by the configured AI
                provider because pixels cannot be regex-scrubbed. Avoid showing personal IDs.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                <Button
                  type="button"
                  className="bg-white text-[#141c2f] hover:bg-[#e6ecff]"
                  onClick={() => void startCamera(facing)}
                >
                  <Camera className="h-4 w-4" /> Enable camera
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className={
                    liveMode
                      ? "border-rose-400 bg-rose-600 text-white hover:bg-rose-700"
                      : "border-white/30 bg-transparent text-white hover:bg-white/10"
                  }
                  onClick={() => void toggleLiveMode()}
                >
                  {liveMode ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-4 w-4" />}
                  {liveMode ? "Stop live mode" : "Start live mode"}
                </Button>
              </div>
              {cameraError && (
                <p
                  className="rounded-md bg-rose-950/70 px-3 py-2 text-xs text-rose-100"
                  role="alert"
                >
                  {cameraError}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Conversation pane */}
        <div className="flex min-h-0 flex-col bg-card">
          <div className="flex items-center justify-between border-b border-brand-line px-4 py-2.5 text-xs text-brand-muted">
            <span className="font-medium text-brand-pine">
              {thinking
                ? "Analyzing question and frame…"
                : recordingClip
                  ? "Recording clip — tap mic to send…"
                  : listening
                    ? "Listening — speak naturally (Esc to stop)…"
                    : speaking
                      ? "Speaking answer (press Esc to interrupt)…"
                      : "Ready — ask aloud or type below"}
            </span>
            {turns.length > 0 && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-brand-teal hover:underline"
                onClick={() => {
                  // Stop hands-free live mode and listening too: a pending
                  // speakReply onDone (or recognition restart) checks
                  // liveModeRef and would otherwise restart listening
                  // right after the clear.
                  liveModeRef.current = false;
                  setLiveMode(false);
                  stopListening();
                  abortRef.current?.abort();
                  thinkingRef.current = false;
                  setThinking(false);
                  stopSpeaking();
                  if (userId) {
                    try {
                      window.localStorage.removeItem(`${LIVE_TURNS_STORAGE_PREFIX}${userId}`);
                    } catch {
                      /* storage unavailable */
                    }
                  }
                  setTurns([]);
                  setError(null);
                }}
              >
                <RefreshCw className="h-3 w-3" /> Clear
              </button>
            )}
          </div>

          <ScrollArea className="min-h-0 flex-1 px-4 py-3" role="log" aria-live="polite">
            {turns.length === 0 && !interimText ? (
              <div className="grid h-full min-h-28 place-items-center text-center text-xs text-brand-muted">
                <div className="max-w-xs space-y-1.5">
                  <p className="font-medium text-brand-ink-soft">Try pointing your camera at:</p>
                  <p>• A printed lab report page</p>
                  <p>• A medicine box label (text reading only, not dosing)</p>
                  <p>• A BP cuff or glucometer display readout</p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {turns.map((turn) => (
                  <div
                    key={turn.id}
                    className={`flex ${turn.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-lg px-3 py-2 text-sm leading-5 ${
                        turn.role === "user"
                          ? "rounded-br-sm bg-primary text-primary-foreground"
                          : turn.emergency
                            ? "rounded-bl-sm border-2 border-rose-500 bg-rose-50 text-rose-950"
                            : "rounded-bl-sm border border-brand-line bg-brand-paper text-brand-ink-soft"
                      }`}
                    >
                      <p
                        className={`mb-1 font-mono text-[9px] font-semibold uppercase tracking-widest ${
                          turn.role === "user"
                            ? "text-primary-foreground/80"
                            : turn.emergency
                              ? "text-rose-700"
                              : "text-brand-teal"
                        }`}
                      >
                        {turn.role === "user"
                          ? turn.hasImage
                            ? `You · Frame attached${turn.frameCapturedAt ? ` ${new Date(turn.frameCapturedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : ""}${turn.frameFacing && turn.frameFacing !== facing ? " · previous camera" : ""}`
                            : "You"
                          : turn.emergency
                            ? "Emergency guidance"
                            : "MediClarity Live"}
                      </p>
                      {turn.text}
                    </div>
                  </div>
                ))}
                {interimText && (
                  <div className="flex justify-end">
                    <div className="max-w-[88%] rounded-lg border border-dashed border-brand-teal bg-brand-mint px-3 py-2 text-sm italic text-brand-pine">
                      {interimText}
                    </div>
                  </div>
                )}
                {thinking && (
                  <div className="flex items-center gap-2 text-xs text-brand-muted">
                    <LoaderCircle className="h-4 w-4 animate-spin text-brand-teal" />
                    Checking safely…
                  </div>
                )}
                <div ref={endRef} />
              </div>
            )}
          </ScrollArea>

          {error && (
            <div
              className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
              role="alert"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1">{error.message}</span>
              {(error.code === "AI_CONSENT_WITHDRAWN" || error.status === 403) && (
                <Link href="/dashboard/settings" className="font-semibold underline">
                  Privacy settings
                </Link>
              )}
              {error.status === 429 && error.code === "VOICE_QUOTA_EXCEEDED" && (
                <Link href="/pricing" className="font-semibold underline">
                  View plans
                </Link>
              )}
              {(error.status === 503 || error.status === 502 || error.status === 404) && (
                <Link href="/dashboard/chat" className="font-semibold underline">
                  Open Record Chat
                </Link>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="border-t border-brand-line bg-brand-paper p-3">
            <div className="flex gap-2">
              {speechSupported ? (
                <Button
                  type="button"
                  size="icon"
                  variant={listening ? "default" : "outline"}
                  className={listening ? "bg-rose-600 text-white hover:bg-rose-700" : ""}
                  aria-label={listening ? "Stop listening" : "Speak question"}
                  disabled={thinking || speaking}
                  onClick={() => (listening ? stopListening() : startListening())}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </Button>
              ) : mediaRecorderSupported ? (
                <Button
                  type="button"
                  size="icon"
                  variant={recordingClip ? "default" : "outline"}
                  className={recordingClip ? "bg-rose-600 text-white hover:bg-rose-700" : ""}
                  aria-label={recordingClip ? "Stop recording and send" : "Record voice clip"}
                  disabled={thinking || speaking}
                  onClick={() => void toggleClipRecorder()}
                >
                  {recordingClip ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </Button>
              ) : null}
              <input
                aria-label="Ask about what your camera sees"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={
                  cameraOn
                    ? "Ask about what you're showing…"
                    : "Ask a question (enable camera to show)…"
                }
                maxLength={1_000}
                className="min-w-0 flex-1 rounded-md border border-brand-line bg-card px-3 py-2 text-sm outline-none focus:border-brand-teal focus:ring-2 focus:ring-brand-mint"
              />
              <Button
                type="submit"
                size="icon"
                className="bg-[#101b3f] text-white hover:bg-[#23345a]"
                disabled={thinking || !typed.trim()}
                aria-label="Send question"
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
          </form>
        </div>
      </div>

      <footer className="grid grid-cols-1 gap-1 border-t border-brand-line bg-brand-paper px-4 py-2 text-[11px] leading-4 text-brand-muted sm:grid-cols-2 sm:gap-4">
        <AiDisclaimer variant="voice" className="text-[11px] leading-4 text-brand-muted" />
        <p className="flex items-start gap-1.5 sm:justify-end">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-700" aria-hidden="true" />
          <span>
            Cannot diagnose rashes, wounds, scans, or doses. Emergencies: call{" "}
            <strong className="text-brand-pine">112</strong> (India).
          </span>
        </p>
      </footer>
    </div>
  );
}
