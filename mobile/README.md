# MediClarity Mobile

Expo (SDK 58) + React Native + TypeScript client for MediClarity,
implementing playbook T10.8. Architecture decision: `docs/adr/0047-mobile-app-expo.md`.

## Run locally (Android emulator)

Prerequisites: Android SDK + JDK 21, the web backend running
(`npm run dev` at the repo root, port 3101, with Groq-or-gateway AI
configured per ADR-0045 — local synthetic QA only).

```bash
# mobile/.env (copy .env.example):
#   EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...   (same Clerk app as web)
#   EXPO_PUBLIC_API_URL=http://10.0.2.2:3101        (Android emulator → host)

cd mobile
npm install --legacy-peer-deps   # @clerk/expo v4 peer ranges need it on SDK 58
npx expo run:android             # builds the dev client, installs, launches + Metro
```

Windows note (measured 2026-12-29): CMake codegen paths exceed the
260-char limit from a deep checkout path (`...Downloads\mediclarity\mobile\...`),
failing the native build. Build from a short path instead (copy `mobile/`
to e.g. `C:\m`, build there) or enable long paths machine-wide
(`LongPathsEnabled=1`). Copies must include packages' `build/` outputs —
never exclude by the bare name `build` when syncing `node_modules`.

The Android emulator reaches the dev backend at `http://10.0.2.2:3101`
(the app default when `EXPO_PUBLIC_API_URL` is unset on Android).

## Verify

```bash
npm run typecheck                # tsc --noEmit (mobile-local tsconfig)
npx @expo/agent-cli typecheck    # sanctioned Expo check
npx @expo/agent-cli lint
npx @expo/agent-cli smoke --android
```

## Structure

- `src/app/` — Expo Router routes (auth gate in `_layout.tsx`, tabs, `more/[section]`)
- `src/screens/` — feature screens (Dashboard/Reports/Upload/Chat/Care/Settings/Auth)
- `src/api.ts` — API client; Clerk Bearer JWT from SecureStore-backed session
- `src/theme.ts` — disclaimer copy (mirrors web `AiDisclaimer` variants verbatim) + tokens

## Notes / known limits (v1)

- No PHI is stored on-device beyond the Clerk session (SecureStore);
  all health data stays server-side (ADR-0047 follow-up: offline vault).
- Doctor packet renders as native content (jsPDF generation stays on
  web); 3D Explain shows the web Pro gate copy.
- Voice: session creation works; spoken conversations currently run in
  the web app (Cloudflare WS), typed questions via Record Chat.
- Store publishing (EAS/App Store/Play) is a human action (accounts).
