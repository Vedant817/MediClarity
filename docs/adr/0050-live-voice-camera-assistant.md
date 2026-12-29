# ADR-0050: Live Camera + Voice Assistant (Ephemeral Turn-Synchronized Vision)

- **Status:** Accepted (2026-12-29, founder-directed)
- **Deciders:** Vedant Mahajan (founder)

## Context

The founder asked for a Gemini Live / GPT Live–style experience across **both** the web app and the Expo Android APK where patients can point their camera live, speak naturally (or type), and ask questions combining what they say with what the camera sees alongside their MediClarity record.

Key constraints from the playbook and repo:

1. **N1 (non-diagnostic):** MediClarity explains lab documents and tracks values; it must never diagnose rashes, wounds, scans, or prescribe/dose medications shown on camera.
2. **N4 (disclaimers):** Every patient-facing AI surface must carry the information-only disclaimer.
3. **N5 (zero PHI retention/leakage):** Live camera frames and short voice clips must never be persisted to MongoDB, Cloudinary, S3, disk, logs, traces, Sentry, or PostHog.
4. **N6 (server-derived identity):** Clerk `auth()` only; never trust client-supplied `userId`.
5. **N7 (`DATA_FLOW_POLICY.md` + `ADR-0045`):** Gemini and OpenAI are not runtime processors in MediClarity. Supported backends are the self-hosted OpenAI-compatible gateway (`AI_PROVIDER=gateway`, default) and double-opt-in Groq with automatic PII scrubbing (`ADR-0045`).
6. **N11 (emergency-safe copy):** Urgent warning signs intercept deterministically before paywall/consent/budget/LLM calls and return `112` (India) copy.
7. **Deployment reality (2026-12-29):** The deployed Vercel backend (`my-mediclarity.vercel.app`) is live and healthy (`database: true`, `aiProvider: groq`), while redeploying the Cloudflare Voice Worker requires refreshed `wrangler` credentials. Building live camera + voice _only_ inside the Cloudflare Worker WebSocket would fail to work on Vercel and the APK today.

## Decision

1. **Architecture: local live preview + turn-synchronized single-frame capture (not continuous raw video streaming).**
   - Camera preview renders locally at device FPS (`<video>` on Web, `CameraView` on Mobile). Zero continuous video stream leaves the device.
   - When the user finishes speaking (or submits a typed question), the client captures **at most one fresh JPEG frame** downscaled to ≤768px long edge, and sends it with the question to `POST /api/voice/vision`.
   - On the server, every image is magic-byte validated (JPEG/PNG/WebP only, ≤2 MB decoded) and re-encoded via `sharp` (`rotate().resize(768, 768, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 75 })`), stripping 100% of EXIF/GPS/XMP/device metadata before reaching any vision model.
   - Frames exist solely in request memory for that turn and are discarded immediately after completion.

2. **Two new server-authenticated, flag-gated routes on Vercel (`FEATURE_VOICE_VISION`, default on, kill-switchable):**
   - `POST /api/voice/vision` — multimodal Q&A combining spoken/typed question, optional single camera frame, bounded conversation history, and compact patient voice context (`getPatientVoiceContext`).
     - `AI_PROVIDER=gateway` (default): OpenAI-compatible `/v1/chat/completions` with `LLM_GATEWAY_VISION_MODEL || LLM_GATEWAY_MODEL`, gated by `assertAllowedGatewayUrl()`.
     - `AI_PROVIDER=groq`: strictly requires `ADR-0045` double opt-in in production (`ALLOW_HOSTED_PHI_LLM=true` + `PRE_RELEASE_ALLOW_HOSTED_LLM=true` + `GROQ_API_KEY`), defaults to `GROQ_VISION_MODEL || DEFAULT_GROQ_VISION_MODEL` (`"qwen/qwen3.8-27b"`, defined in `src/lib/voice-vision.ts`), and scrubs direct identifiers from text/history/context via `scrubForExternalApi` with in-memory placeholder restoration.
   - `POST /api/voice/transcribe` — short push-to-talk audio clip (≤2 MB, `.m4a`/`.mp3`/`.wav`/`.webm`/`.ogg`) -> transcript via Groq `whisper-large-v3-turbo` (`GROQ_STT_MODEL`) or OpenAI-compatible gateway `/v1/audio/transcriptions`. Zero storage, zero transcript logging.

3. **Shared deterministic safety pipeline (`src/lib/voice-vision.ts`):**
   - Mirrors `cloudflare/voice-agent/src/voice-safety.ts`:
     - Emergency intercept (`isEmergencyUtterance`) runs **before** consent, budget, and model calls (F-SU-52 parity), returning localized `112` copy immediately.
     - Explicit refusal for diagnostic claims (skin rashes, moles, wounds, scans, "you have X"), prescribing, and dosing changes.
     - Reassurance scrubber (EN + HI) and dosing-question guard.
     - Prompt-injection/secret scrubber, markdown stripper for clean TTS speech, and mandatory information-only disclaimer (`N4`).

4. **Frontend UX (Web & Mobile parity):**
   - **Web (`/dashboard/voice`):** adds a mode switcher (`"Live Camera + Voice"` alongside the existing `"Voice Call"` Cloudflare worker studio). Live camera preview, `CAMERA LIVE` indicator, explicit consent notice, flip camera, hands-free loop via Web Speech API `SpeechRecognition` + `speechSynthesis` with barge-in (`Stop speaking` / `Esc`), plus typed fallback. Calling off or unmounting stops every `MediaStreamTrack` immediately.
   - **Mobile APK (`mobile/src/screens/LiveCamera.tsx`):** `expo-camera` (`CameraView`) + `expo-audio` push-to-talk recording -> `/api/voice/transcribe` -> snap frame -> `/api/voice/vision` -> `expo-speech` spoken reply with Stop/Interrupt, flip camera, typed fallback, and instant camera kill/unmount.
   - **Cloudflare Voice Worker (`cloudflare/voice-agent/`):** no vision helper is built in the worker yet — multimodal turns run through the Vercel routes above (`src/lib/voice-vision.ts` + `POST /api/voice/vision`). The worker's `workers-ai-llm.ts` provides text-only answers (`generateVoiceAnswer` / `repairSpokenTranscript`); adding multimodal turns to the Durable Object WebSocket protocol is a follow-up once `wrangler` auth is refreshed.

## Alternatives considered

1. **Direct client-to-Gemini Live / OpenAI Realtime WebSocket.** Rejected: violates N7 (`DATA_FLOW_POLICY.md` allowlist), bypasses server-side identity/consent/budget/emergency-intercept/safety-sanitizer gates, exposes API keys or requires new paid vendor accounts (`HUMAN_ACTIONS`).
2. **Continuous 1 FPS video streaming over WebSocket/HTTP.** Rejected: ~20× higher token/TPM cost during silence, stale-frame drift, serverless body/timeout pressure, and unnecessary exposure of home/background frames.
3. **Cloudflare Worker WebSocket only.** Rejected: cannot be deployed right now due to expired `wrangler` auth and secret mismatch, leaving Vercel and the shareable APK without the feature.

## Trade-offs

- Turn-synchronized HTTP is ~1–3s per turn (capture + STT + vision LLM + TTS) instead of sub-second full-duplex streaming; in return, every frame is fresh, EXIF-stripped, budget-gated, deterministically safety-checked, and never persisted.
- Web hands-free listening relies on browser `SpeechRecognition` (works in Chrome/Edge/Safari, graceful typed fallback in Firefox/unsupported browsers); mobile uses `expo-audio` + `/api/voice/transcribe` so it works identically on every Android phone regardless of OEM keyboard/speech engine.
- Image pixels cannot be regex-scrubbed the way text can (e.g., a name printed inside a photographed lab report); explicit pre-camera consent text warns users to frame only what they want to discuss and avoid showing IDs/sensitive personal details.

## Drawbacks / risks

- On hosted Groq free tier (`ADR-0045`), vision requests share TPM/RPD quotas and model availability can change; `GROQ_VISION_MODEL` and `GROQ_STT_MODEL` are env-configurable, and `FEATURE_VOICE_VISION=false` disables the feature immediately without a deploy.
- Self-hosted open-weight vision (e.g. `Qwen2.5-VL` behind vLLM, via `LLM_GATEWAY_VISION_MODEL`) requires GPU hosting (`HA-016`) before regulated production PHI.
- Clinical review of vision refusal copy and red-team eval coverage should accompany any promotion beyond early-access testing.

## Reversibility

High: isolated to two new API routes, one shared safety helper, one new web component (`LiveCameraVoice.tsx`), one new mobile screen (`LiveCamera.tsx`), and one optional env flag (`FEATURE_VOICE_VISION`). Setting `FEATURE_VOICE_VISION=false` disables both endpoints immediately.

## Follow-ups

- Add multimodal red-team cases to the eval suite (photos of rashes, pills, normal-looking charts, Hindi/Hinglish prompts).
- Add multimodal (vision) turns to the Cloudflare Durable Object WebSocket protocol once `wrangler` auth is refreshed.
- Self-host vision + Indic Whisper behind `AI_PROVIDER=gateway` when GPU infrastructure (`HA-016`) is provisioned.
