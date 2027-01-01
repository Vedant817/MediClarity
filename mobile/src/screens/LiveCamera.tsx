import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { CameraView, type CameraType, useCameraPermissions } from "expo-camera";
import {
  AudioModule,
  AudioQuality,
  IOSOutputFormat,
  type RecordingOptions,
  setAudioModeAsync,
  useAudioRecorder,
} from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import * as Speech from "expo-speech";
import { useRouter, type Href } from "expo-router";
import { useUser } from "@clerk/expo";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Camera from "lucide-react-native/icons/camera";
import CameraOff from "lucide-react-native/icons/camera-off";
import Mic from "lucide-react-native/icons/mic";
import Send from "lucide-react-native/icons/send";
import Square from "lucide-react-native/icons/square";
import SwitchCamera from "lucide-react-native/icons/switch-camera";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import Volume2 from "lucide-react-native/icons/volume-2";
import { api, ApiError, MAX_AUDIO_BYTES, safeUpgradeUrl, transcribeAudioClip } from "../api";
import { Banner, Button, Disclaimer, SelectChip, hapticLight, PageWash } from "../components/ui";
import { useTextSize } from "../text-size";
import {
  DISCLAIMER_AI,
  EMERGENCY_SHORT,
  WEB_APP_URL,
  colors,
  fonts,
  radius,
  useMobileColorScheme,
} from "../theme";
import {
  loadLiveTurns,
  MAX_PERSISTED_TURNS,
  saveLiveTurns,
  type PersistedLiveTurn,
} from "../turns-store";

type Turn = PersistedLiveTurn;

// Matches src/config/voice-languages.ts (all 10 Indian languages).
const LANGUAGES = [
  { locale: "en-IN", label: "English" },
  { locale: "hi-IN", label: "हिन्दी" },
  { locale: "pa-IN", label: "ਪੰਜਾਬੀ" },
  { locale: "bn-IN", label: "বাংলা" },
  { locale: "ta-IN", label: "தமிழ்" },
  { locale: "te-IN", label: "తెలుగు" },
  { locale: "mr-IN", label: "मराठी" },
  { locale: "gu-IN", label: "ગુજરાતી" },
  { locale: "kn-IN", label: "ಕನ್ನಡ" },
  { locale: "ml-IN", label: "മലയാളം" },
] as const;

// Mono 16 kHz AAC keeps 60s push-to-talk clips ~240 KB (well under the 2 MB cap)
// and gives Whisper clean speech fidelity.
const VOICE_CLIP_OPTIONS: RecordingOptions = {
  extension: ".m4a",
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 32_000,
  android: {
    outputFormat: "mpeg4",
    audioEncoder: "aac",
  },
  ios: {
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.LOW,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: {
    mimeType: "audio/webm",
    bitsPerSecond: 32_000,
  },
};

const MAX_FRAME_BASE64_CHARS = 2_800_000;

export default function LiveCameraScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { scale } = useTextSize();
  const { user, isLoaded } = useUser();
  const userId = user?.id ?? null;
  const [cameraPerm, requestCameraPerm] = useCameraPermissions();
  const [cameraOn, setCameraOn] = useState(false);
  const [facing, setFacing] = useState<CameraType>("back");
  const [locale, setLocale] = useState<string>("en-IN");
  const [recording, setRecording] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [frameNotice, setFrameNotice] = useState("");
  const [ttsNotice, setTtsNotice] = useState("");
  const [typed, setTyped] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState("");
  const [errorStatus, setErrorStatus] = useState<number | undefined>();
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const [errorUpgradeUrl, setErrorUpgradeUrl] = useState<string | undefined>();
  const [lastFailedTurn, setLastFailedTurn] = useState<{ id: string; text: string } | null>(null);
  const [permSettingsPrompt, setPermSettingsPrompt] = useState(false);

  const cameraRef = useRef<CameraView | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const turnsRef = useRef<Turn[]>([]);
  // undefined = restore in flight / not yet restored for any user.
  const restoredUserRef = useRef<string | null | undefined>(undefined);
  const restoreSeqRef = useRef(0);
  // In-flight restoration promise for the current user; sends await it
  // before building request history (see askQuestion).
  const restorePromiseRef = useRef<Promise<void> | null>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const recordingRef = useRef(false);
  const frameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxRecordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recorder = useAudioRecorder(VOICE_CLIP_OPTIONS);
  const recorderRef = useRef(recorder);

  turnsRef.current = turns;
  recordingRef.current = recording;
  recorderRef.current = recorder;

  const hasEmergencyTurn = turns.some((t) => t.emergency);

  // Restore this user's persisted turns on mount (and on account switch) so
  // a restart/background-kill does not lose the conversation, and the turns
  // are back in state before the next send builds its /api/voice/vision
  // history. Per-user SecureStore keying (turns-store) means a different
  // account's turns are never loaded here; switching accounts discards the
  // previous user's in-memory turns instead of carrying them over.
  useEffect(() => {
    if (!isLoaded) return;
    const targetUserId = userId;
    const previousUserId = restoredUserRef.current;
    const seq = ++restoreSeqRef.current;
    restoredUserRef.current = undefined;
    if (previousUserId !== undefined && previousUserId !== targetUserId) {
      setTurns([]);
    }
    let cancelled = false;
    const promise = (async () => {
      const restored = targetUserId ? await loadLiveTurns(targetUserId) : [];
      if (cancelled || seq !== restoreSeqRef.current || !mountedRef.current) return;
      restoredUserRef.current = targetUserId;
      // Turns appended while the restore was in flight stay after the
      // restored ones (append-only), de-duplicated by id. Computed from
      // the turnsRef snapshot and synced back into the ref synchronously
      // so a send awaiting this promise reads the merged history even
      // before the render lands.
      const currentTurns = turnsRef.current;
      let merged = restored;
      if (currentTurns.length > 0) {
        const restoredIds = new Set(restored.map((t) => t.id));
        const addedWhileRestoring = currentTurns.filter((t) => !restoredIds.has(t.id));
        merged = [...restored, ...addedWhileRestoring].slice(-MAX_PERSISTED_TURNS);
      }
      turnsRef.current = merged;
      setTurns(merged);
    })();
    restorePromiseRef.current = promise;
    return () => {
      cancelled = true;
    };
  }, [isLoaded, userId]);

  // Persist every turns change for the restored user. The restoredUserRef
  // guard stops the initial empty state — and a previous user's turns
  // during an account switch — from overwriting the target user's entry
  // before its restore has completed.
  useEffect(() => {
    if (!userId || restoredUserRef.current !== userId) return;
    void saveLiveTurns(userId, turns);
  }, [turns, userId]);

  useEffect(() => {
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(
      () => scrollRef.current?.scrollToEnd({ animated: true }),
      80,
    );
  }, [turns, thinking, error]);

  useEffect(() => {
    let active = true;
    setTtsNotice("");
    Speech.getAvailableVoicesAsync()
      .then((voices) => {
        if (!active || !Array.isArray(voices) || voices.length === 0) return;
        const langPrefix = locale.toLowerCase().split("-")[0];
        const hasMatch = voices.some((v) => {
          const vl = (v.language ?? "").toLowerCase();
          return (
            vl === locale.toLowerCase() || vl.startsWith(`${langPrefix}-`) || vl === langPrefix
          );
        });
        if (!hasMatch) {
          setTtsNotice(
            "Voice playback for this language isn't installed on this phone — replies stay readable below.",
          );
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [locale]);

  // Release hardware camera immediately when app moves to the background.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        setCameraOn(false);
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (frameTimerRef.current) clearTimeout(frameTimerRef.current);
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      if (maxRecordTimerRef.current) clearTimeout(maxRecordTimerRef.current);
      Speech.stop().catch(() => undefined);
      const activeRecorder = recorderRef.current;
      const uriBeforeStop = activeRecorder.uri;
      if (recordingRef.current) {
        void activeRecorder
          .stop()
          .catch(() => undefined)
          .finally(() => {
            const target = activeRecorder.uri || uriBeforeStop;
            if (target) {
              void FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
            }
          });
      } else if (uriBeforeStop) {
        void FileSystem.deleteAsync(uriBeforeStop, { idempotent: true }).catch(() => undefined);
      }
      void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(
        () => undefined,
      );
    };
  }, []);

  const flashFrameNotice = useCallback((message: string, durationMs = 1500) => {
    if (frameTimerRef.current) clearTimeout(frameTimerRef.current);
    setFrameNotice(message);
    frameTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setFrameNotice("");
    }, durationMs);
  }, []);

  const stopSpeaking = useCallback(() => {
    Speech.stop().catch(() => undefined);
    setSpeaking(false);
  }, []);

  const speakReply = useCallback(
    (text: string) => {
      Speech.stop().catch(() => undefined);
      setSpeaking(true);
      Speech.speak(text.slice(0, 2_000), {
        language: locale,
        rate: 1.0,
        onDone: () => {
          if (mountedRef.current) setSpeaking(false);
        },
        onStopped: () => {
          if (mountedRef.current) setSpeaking(false);
        },
        onError: () => {
          if (mountedRef.current) setSpeaking(false);
        },
      });
    },
    [locale],
  );

  const enableCamera = useCallback(async () => {
    setError("");
    setErrorStatus(undefined);
    setErrorCode(undefined);
    setErrorUpgradeUrl(undefined);
    setPermSettingsPrompt(false);
    if (cameraPerm?.granted) {
      setCameraOn(true);
      return;
    }
    const res = await requestCameraPerm();
    if (!res.granted) {
      setPermSettingsPrompt(!res.canAskAgain);
      setError(
        "Camera permission is needed to show items. You can still ask questions by voice or text.",
      );
      return;
    }
    setCameraOn(true);
  }, [cameraPerm?.granted, requestCameraPerm]);

  const askQuestion = useCallback(
    async (raw: string, opts?: { skipBusyCheck?: boolean }) => {
      const question = raw.trim();
      if (!question || (!opts?.skipBusyCheck && busyRef.current)) return;
      if (!opts?.skipBusyCheck) busyRef.current = true;
      stopSpeaking();
      setError("");
      setErrorStatus(undefined);
      setErrorCode(undefined);
      setErrorUpgradeUrl(undefined);
      setPermSettingsPrompt(false);

      let imageBase64: string | undefined;
      if (cameraOn && cameraRef.current) {
        let rawUri: string | undefined;
        let resizedUri: string | undefined;
        let secondUri: string | undefined;
        try {
          const photo = await cameraRef.current.takePictureAsync({
            base64: false,
            quality: 0.8,
            shutterSound: false,
          });
          rawUri = photo?.uri;
          if (rawUri) {
            const origW = photo?.width ?? 0;
            const origH = photo?.height ?? 0;
            const resizeAction =
              origW > 0 && origH > 0
                ? origW >= origH
                  ? origW > 768
                    ? [{ resize: { width: 768 } }]
                    : []
                  : origH > 768
                    ? [{ resize: { height: 768 } }]
                    : []
                : [{ resize: { width: 768 } }];
            const resized = await manipulateAsync(rawUri, resizeAction, {
              compress: 0.7,
              format: SaveFormat.JPEG,
              base64: true,
            });
            resizedUri = resized.uri;
            if (resized.base64 && resized.base64.length <= MAX_FRAME_BASE64_CHARS) {
              imageBase64 = resized.base64;
            } else {
              const fallbackResize =
                origW > 0 && origH > 0
                  ? origH > origW
                    ? [{ resize: { height: 640 } }]
                    : [{ resize: { width: 640 } }]
                  : [{ resize: { width: 640 } }];
              const smaller = await manipulateAsync(rawUri, fallbackResize, {
                compress: 0.45,
                format: SaveFormat.JPEG,
                base64: true,
              });
              secondUri = smaller.uri;
              if (smaller.base64 && smaller.base64.length <= MAX_FRAME_BASE64_CHARS) {
                imageBase64 = smaller.base64;
              } else {
                flashFrameNotice("Frame too large — sent question without image", 2400);
              }
            }
            if (imageBase64) flashFrameNotice("Frame captured for this turn", 1400);
          }
        } catch {
          flashFrameNotice("Camera capture failed — sent question without image", 2400);
        } finally {
          for (const tempUri of [rawUri, resizedUri, secondUri]) {
            if (tempUri) {
              void FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => undefined);
            }
          }
        }
      }

      if (!mountedRef.current) {
        busyRef.current = false;
        return;
      }

      // Await SecureStore restoration before building history: a follow-up
      // sent while the load is still pending must carry the restored
      // conversation, not an empty history (merging turns into state
      // afterwards cannot repair an already-dispatched request). The
      // merged turns are synced into turnsRef before the promise
      // resolves; re-check once for an account switch during the await.
      if (restorePromiseRef.current) await restorePromiseRef.current;
      if (restoredUserRef.current !== userId && restorePromiseRef.current) {
        await restorePromiseRef.current;
      }
      if (!mountedRef.current) {
        busyRef.current = false;
        return;
      }

      const history = turnsRef.current.slice(-6).map((t) => ({
        role: t.role,
        content: t.text.slice(0, 500),
      }));
      const userTurn: Turn = {
        id: `${Date.now()}-u`,
        role: "user",
        text: question,
        hasImage: Boolean(imageBase64),
      };
      setTurns((prev) => [...prev, userTurn]);
      setThinking(true);
      // No frame captured (camera off, or capture failed/too large): send the
      // question UNCHANGED. The vision route's system prompt already branches
      // on hasImage=false ("No camera image is attached… do not refer to
      // anything shown in an image"), and appending that instruction to the
      // patient utterance would pollute the deterministic diagnosis/emergency
      // guards (and risk truncating the patient's own words). The displayed
      // turn keeps the raw question either way.
      const framedQuestion = question;
      try {
        const data = await api.post<{ reply?: string; emergency?: boolean }>(
          "/api/voice/vision",
          {
            question: framedQuestion,
            imageBase64,
            mimeType: imageBase64 ? "image/jpeg" : undefined,
            locale,
            history,
          },
          { timeoutMs: 35_000 },
        );
        if (!mountedRef.current) return;
        const reply = data.reply || "I couldn't generate an answer. Please try again.";
        setTurns((prev) => [
          ...prev,
          {
            id: `${Date.now()}-a`,
            role: "assistant",
            text: reply,
            emergency: Boolean(data.emergency),
          },
        ]);
        speakReply(reply);
        setLastFailedTurn(null);
      } catch (err) {
        if (!mountedRef.current) return;
        // Remember the failed turn so the error banner can offer a true
        // retry (wave-1 mobile QA B14) instead of forcing a retype.
        setLastFailedTurn({ id: userTurn.id, text: question });
        if (err instanceof ApiError) {
          setError(err.message);
          setErrorStatus(err.status);
          setErrorCode(err.code);
          setErrorUpgradeUrl(err.upgradeUrl);
        } else {
          setError("Could not reach MediClarity right now.");
        }
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setThinking(false);
      }
    },
    [cameraOn, flashFrameNotice, locale, speakReply, stopSpeaking, userId],
  );

  const stopAndTranscribe = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    if (maxRecordTimerRef.current) {
      clearTimeout(maxRecordTimerRef.current);
      maxRecordTimerRef.current = null;
    }
    setRecording(false);
    recordingRef.current = false;
    let clipUri: string | null = null;
    try {
      await recorder.stop();
      clipUri = recorder.uri;
      if (!clipUri) {
        busyRef.current = false;
        setError("No audio was recorded. Try again or type your question.");
        return;
      }
      const info = await FileSystem.getInfoAsync(clipUri).catch(() => null);
      if (!info || !info.exists || typeof info.size !== "number" || info.size <= 0) {
        busyRef.current = false;
        setError("No audio was recorded. Try again or type your question.");
        return;
      }
      if (info.size > MAX_AUDIO_BYTES) {
        busyRef.current = false;
        setError("That recording is too long (max 2 MB). Ask a shorter question.");
        return;
      }
      setThinking(true);
      const transcript = await transcribeAudioClip(clipUri, locale);
      if (!mountedRef.current) return;
      if (!transcript) {
        busyRef.current = false;
        setThinking(false);
        setError("I didn't catch any speech. Speak a bit closer to the mic or type below.");
        return;
      }
      setThinking(false);
      await askQuestion(transcript, { skipBusyCheck: true });
    } catch (err) {
      busyRef.current = false;
      if (mountedRef.current) {
        setThinking(false);
        if (err instanceof ApiError) {
          setError(err.message);
          setErrorStatus(err.status);
          setErrorCode(err.code);
          setErrorUpgradeUrl(err.upgradeUrl);
        } else {
          setError("Could not transcribe that clip. You can type your question below.");
        }
      }
    } finally {
      // Delete local audio immediately and restore playback mode (N5).
      if (clipUri) {
        void FileSystem.deleteAsync(clipUri, { idempotent: true }).catch(() => undefined);
      }
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: false,
      }).catch(() => undefined);
    }
  }, [askQuestion, locale, recorder]);

  const toggleRecording = useCallback(async () => {
    if (busyRef.current) return;
    stopSpeaking();
    setError("");
    setErrorStatus(undefined);
    setErrorCode(undefined);
    setErrorUpgradeUrl(undefined);
    setPermSettingsPrompt(false);

    if (recordingRef.current) {
      await stopAndTranscribe();
      return;
    }

    busyRef.current = true;
    try {
      const perm = await AudioModule.requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setPermSettingsPrompt(!perm.canAskAgain);
        setError("Microphone permission is needed to speak. You can type your question below.");
        return;
      }
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: true,
      });
      await recorder.prepareToRecordAsync();
      recorder.record({ forDuration: 60 });
      hapticLight();
      setRecording(true);
      recordingRef.current = true;
      if (maxRecordTimerRef.current) clearTimeout(maxRecordTimerRef.current);
      maxRecordTimerRef.current = setTimeout(() => {
        if (mountedRef.current && recordingRef.current) {
          void stopAndTranscribe();
        }
      }, 60_500);
    } catch {
      setRecording(false);
      recordingRef.current = false;
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(
        () => undefined,
      );
      setError("Could not start the microphone. You can type your question below.");
    } finally {
      busyRef.current = false;
    }
  }, [recorder, stopAndTranscribe, stopSpeaking]);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <PageWash />
      {/* Live Camera Viewport */}
      <View
        style={{
          height: 290,
          backgroundColor: colors.brandDeep,
          overflow: "hidden",
          position: "relative",
        }}
      >
        {cameraOn ? (
          <>
            <CameraView
              ref={cameraRef}
              style={{ flex: 1 }}
              facing={facing}
              onMountError={() => {
                setCameraOn(false);
                setError(
                  "Could not start the camera on this device. You can still ask questions by voice or text.",
                );
              }}
            />
            <View
              style={{
                position: "absolute",
                top: 12,
                left: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: "#b91c1c",
                borderRadius: radius.pill,
                paddingHorizontal: 10,
                paddingVertical: 5,
              }}
            >
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: "#fff" }} />
              <Text
                style={{
                  fontFamily: fonts.bold,
                  fontSize: 10.5,
                  color: "#fff",
                  letterSpacing: 0.8,
                }}
              >
                CAMERA LIVE
              </Text>
            </View>
            {!!frameNotice && (
              <View
                style={{
                  position: "absolute",
                  bottom: 58,
                  alignSelf: "center",
                  backgroundColor: "rgba(16,27,63,0.9)",
                  borderRadius: radius.pill,
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                }}
              >
                <Text style={{ fontFamily: fonts.semiBody, fontSize: 12, color: "#fff" }}>
                  {frameNotice}
                </Text>
              </View>
            )}
            <View
              style={{
                position: "absolute",
                bottom: 10,
                right: 12,
                flexDirection: "row",
                gap: 8,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Flip camera"
                onPress={() => setFacing((c) => (c === "back" ? "front" : "back"))}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  backgroundColor: "rgba(16,27,63,0.82)",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <SwitchCamera size={19} color="#fff" />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Turn camera off"
                onPress={() => setCameraOn(false)}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  backgroundColor: "rgba(185,28,28,0.9)",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <CameraOff size={19} color="#fff" />
              </Pressable>
            </View>
          </>
        ) : (
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 24,
              gap: 10,
            }}
          >
            <View
              style={{
                width: 52,
                height: 52,
                borderRadius: radius.pill,
                backgroundColor: "rgba(255,255,255,0.12)",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.28)",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Camera size={25} color="#fff" />
            </View>
            <Text
              style={{
                fontFamily: fonts.displayBold,
                fontSize: 16,
                color: "#fff",
                textAlign: "center",
              }}
            >
              Live Camera + Voice
            </Text>
            <Text
              style={{
                fontFamily: fonts.body,
                fontSize: 11.5,
                color: "rgba(255,255,255,0.85)",
                textAlign: "center",
                lineHeight: 16,
              }}
            >
              Preview stays on your phone. Only one EXIF-stripped compressed frame is sent when you
              ask — never recorded or stored. Under hosted pre-release mode, that frame is processed
              transiently by the configured AI provider because pixels cannot be regex-scrubbed.
              Avoid showing personal IDs.
            </Text>
            <Button
              label="Enable camera"
              variant="white"
              onPress={enableCamera}
              style={{ marginTop: 4, marginBottom: 0 }}
            />
          </View>
        )}
      </View>

      {/* Sticky Emergency Banner (N11) */}
      {hasEmergencyTurn && (
        <View
          style={{
            backgroundColor: colors.danger,
            paddingHorizontal: 14,
            paddingVertical: 10,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <TriangleAlert size={18} color="#fff" />
            <Text style={{ fontFamily: fonts.semiBody, fontSize: 12.5, color: "#fff", flex: 1 }}>
              Possible emergency — call 112 (India) or local emergency services now.
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Call 112 emergency services"
            onPress={() => void Linking.openURL("tel:112").catch(() => undefined)}
            style={{
              backgroundColor: "#fff",
              borderRadius: radius.pill,
              paddingHorizontal: 12,
              paddingVertical: 7,
            }}
          >
            <Text style={{ fontFamily: fonts.displayBold, fontSize: 12.5, color: colors.danger }}>
              Call 112
            </Text>
          </Pressable>
        </View>
      )}

      {/* Language chips (all 10 Indian voice locales) */}
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: colors.line,
          backgroundColor: colors.card,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            gap: 6,
            paddingHorizontal: 14,
            paddingVertical: 10,
          }}
        >
          {LANGUAGES.map((l) => (
            <SelectChip
              key={l.locale}
              label={l.label}
              active={locale === l.locale}
              onPress={() => setLocale(l.locale)}
            />
          ))}
        </ScrollView>
        {!!ttsNotice && (
          <Text
            style={{
              fontFamily: fonts.body,
              fontSize: 11.5,
              color: colors.muted,
              paddingHorizontal: 14,
              paddingBottom: 8,
            }}
          >
            {ttsNotice}
          </Text>
        )}
      </View>

      {/* Conversation transcript */}
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 14, paddingBottom: 12 }}
        keyboardShouldPersistTaps="handled"
      >
        {turns.length === 0 ? (
          <View style={{ paddingVertical: 16, gap: 6 }}>
            <Text style={{ fontFamily: fonts.displayBold, fontSize: 15, color: colors.ink }}>
              Show &amp; ask anything about:
            </Text>
            <Text style={{ fontFamily: fonts.body, fontSize: 13.5, color: colors.muted }}>
              • A printed lab report page
            </Text>
            <Text style={{ fontFamily: fonts.body, fontSize: 13.5, color: colors.muted }}>
              • A medicine box label (text reading only, not dosing)
            </Text>
            <Text style={{ fontFamily: fonts.body, fontSize: 13.5, color: colors.muted }}>
              • A BP cuff or glucometer display readout
            </Text>
            <Text
              style={{ fontFamily: fonts.body, fontSize: 12, color: colors.faint, marginTop: 6 }}
            >
              {EMERGENCY_SHORT}
            </Text>
          </View>
        ) : (
          turns.map((turn) => (
            <View
              key={turn.id}
              style={{
                alignSelf: turn.role === "user" ? "flex-end" : "flex-start",
                maxWidth: "88%",
                backgroundColor:
                  turn.role === "user"
                    ? colors.brand
                    : turn.emergency
                      ? colors.dangerTint
                      : colors.card,
                borderWidth: turn.role === "user" ? 0 : 1,
                borderColor: turn.emergency ? colors.danger : colors.line,
                borderRadius: 22,
                paddingHorizontal: 13,
                paddingVertical: 10,
                marginBottom: 10,
              }}
            >
              <Text
                style={{
                  fontFamily: fonts.bold,
                  fontSize: 10,
                  letterSpacing: 0.7,
                  textTransform: "uppercase",
                  color:
                    turn.role === "user"
                      ? "rgba(255,255,255,0.8)"
                      : turn.emergency
                        ? colors.danger
                        : colors.brandDark,
                  marginBottom: 3,
                }}
              >
                {turn.role === "user"
                  ? turn.hasImage
                    ? "You · Frame attached"
                    : "You · No image (record question)"
                  : turn.emergency
                    ? "Emergency guidance"
                    : "MediClarity Live"}
              </Text>
              <Text
                style={{
                  fontFamily: fonts.body,
                  fontSize: Math.round(14.5 * scale),
                  lineHeight: Math.round(20 * scale),
                  color: turn.role === "user" ? "#fff" : colors.ink,
                }}
              >
                {turn.text}
              </Text>
            </View>
          ))
        )}

        {thinking && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 }}>
            <ActivityIndicator color={colors.brand} size="small" />
            <Text style={{ fontFamily: fonts.body, fontSize: 13, color: colors.muted }}>
              Listening &amp; checking safely…
            </Text>
          </View>
        )}

        {!!error && (
          <View style={{ marginBottom: 8 }}>
            <Banner tone="danger">{error}</Banner>
            {lastFailedTurn && !thinking ? (
              <Button
                label="Retry question"
                variant="ghost"
                style={{ marginBottom: 8 }}
                onPress={() => {
                  const failed = lastFailedTurn;
                  setLastFailedTurn(null);
                  setTurns((prev) => prev.filter((t) => t.id !== failed.id));
                  void askQuestion(failed.text);
                }}
              />
            ) : null}
            {permSettingsPrompt && (
              <Button
                label="Open App Settings"
                variant="ghost"
                onPress={() => void Linking.openSettings().catch(() => undefined)}
                style={{ marginBottom: 8 }}
              />
            )}
            {errorCode === "AI_CONSENT_WITHDRAWN" && (
              <Button
                label="Open Privacy Settings"
                variant="ghost"
                onPress={() => router.push("/more/settings" as Href)}
                style={{ marginBottom: 8 }}
              />
            )}
            {errorStatus === 404 && (
              <Button
                label="Use Record Chat instead"
                variant="ghost"
                onPress={() => router.push("/chat" as Href)}
                style={{ marginBottom: 8 }}
              />
            )}
            {(errorStatus === 402 ||
              (errorStatus === 429 && errorCode === "VOICE_QUOTA_EXCEEDED")) && (
              <Button
                label="Compare plans on web"
                variant="ghost"
                onPress={() =>
                  void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, errorUpgradeUrl)).catch(
                    () => undefined,
                  )
                }
                style={{ marginBottom: 8 }}
              />
            )}
          </View>
        )}
        <Disclaimer text={DISCLAIMER_AI} />
      </ScrollView>

      {/* Voice + text controls */}
      <View
        style={{
          backgroundColor: colors.card,
          borderTopWidth: 1,
          borderTopColor: colors.line,
          paddingHorizontal: 14,
          paddingTop: 10,
          paddingBottom: Math.max(insets.bottom, 14) + 6,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={recording ? "Stop recording and send" : "Speak question"}
            disabled={thinking}
            onPress={() => void toggleRecording()}
            style={{
              width: 46,
              height: 46,
              borderRadius: 23,
              backgroundColor: recording ? colors.danger : colors.brand,
              alignItems: "center",
              justifyContent: "center",
              opacity: thinking ? 0.5 : 1,
            }}
          >
            {recording ? <Square size={18} color="#fff" /> : <Mic size={20} color="#fff" />}
          </Pressable>
          <View
            style={{
              flex: 1,
              backgroundColor: colors.bg,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.pill,
              paddingHorizontal: 14,
            }}
          >
            <TextInput
              value={typed}
              onChangeText={setTyped}
              maxLength={1000}
              placeholder={
                recording
                  ? "Recording (max 60s) — tap stop to send"
                  : cameraOn
                    ? "Or type a question…"
                    : "Ask about your saved records…"
              }
              placeholderTextColor={colors.faint}
              editable={!recording}
              onSubmitEditing={() => {
                const q = typed;
                setTyped("");
                void askQuestion(q);
              }}
              returnKeyType="send"
              style={{
                fontFamily: fonts.body,
                fontSize: Math.round(14.5 * scale),
                color: colors.ink,
                paddingVertical: 11,
              }}
            />
          </View>
          {speaking ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Stop speaking"
              onPress={stopSpeaking}
              style={{
                width: 46,
                height: 46,
                borderRadius: 23,
                backgroundColor: colors.brandTint,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Volume2 size={20} color={colors.brandDark} />
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send question"
              disabled={thinking || !typed.trim()}
              onPress={() => {
                const q = typed;
                setTyped("");
                void askQuestion(q);
              }}
              style={{
                width: 46,
                height: 46,
                borderRadius: 23,
                backgroundColor: colors.brand,
                alignItems: "center",
                justifyContent: "center",
                opacity: thinking || !typed.trim() ? 0.45 : 1,
              }}
            >
              <Send size={18} color="#fff" />
            </Pressable>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
