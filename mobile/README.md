# MediClarity Mobile

Expo (SDK 58) + React Native + TypeScript client for MediClarity,
implementing playbook T10.8. Architecture decision: `docs/adr/0047-mobile-app-expo.md`.

## Build a shareable release APK (Windows)

A release APK bundles the JavaScript, uses the MediClarity teal icon/splash,
disables the dev-client overlay, and talks directly to the deployed HTTPS
backend (`https://my-mediclarity.vercel.app`) — no Metro server or emulator
needed on your friends' phones.

Prerequisites: Android SDK + JDK 21 (or use EAS cloud builds via `mobile/eas.json`).

```powershell
# Builds in temporary C:\m (avoids Windows' 260-char CMake path limit), writes
# output/mediclarity-release.apk (gitignored), and removes C:\m afterward.
# Pass -KeepBuildDir to retain C:\m for faster rebuilds while debugging.
powershell -ExecutionPolicy Bypass -File mobile/scripts/build-release-apk.ps1

# Or target the custom domain:
powershell -ExecutionPolicy Bypass -File mobile/scripts/build-release-apk.ps1 -ApiUrl "https://mediclarity.vedant31.tech"
```

### Sharing notes

- **Clerk key:** `build-release-apk.ps1` reads the **publishable** key
  (`pk_test_...` or `pk_live_...`) from `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`,
  `mobile/.env`, or root `.env`. Make sure it matches the Clerk instance
  configured on Vercel — never put secret keys (`sk_...`) in the mobile app.
- **Signing:** Local `gradlew assembleRelease` signs with the debug keystore
  for direct sideload testing with friends. For Play Store distribution or
  public releases, generate and configure a private release keystore (or use
  `npx eas build --platform android --profile production`).
- **Uploads on Vercel:** Files up to 3 MB upload directly via native multipart;
  3–15 MB camera photos automatically use `/api/uploads/sessions` (1 MB chunks)
  to stay under Vercel's 4.5 MB serverless request body limit.

## Run locally (Android emulator)

```bash
# mobile/.env (copy .env.example):
#   EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...   (same Clerk app as web)
#   EXPO_PUBLIC_API_URL=http://10.0.2.2:3101        (Android emulator -> host)

cd mobile
npm install --legacy-peer-deps   # @clerk/expo v4 peer ranges need it on SDK 58
npx expo run:android             # builds dev client, installs, launches + Metro
```

When `EXPO_PUBLIC_API_URL` is unset:

- Development builds (`__DEV__`) default to `http://10.0.2.2:3101` (Android) / `http://localhost:3101` (iOS).
- Release builds (`!__DEV__`) default to `https://my-mediclarity.vercel.app`.

## Verify

```bash
npm --prefix mobile run typecheck
```

## Structure

- `src/app/` — Expo Router routes (auth gate + status bar in `_layout.tsx`, floating tabs, `more/[section]`)
- `src/screens/` — feature screens (`Auth`, `Home`, `Upload`, `Chat`, `LiveCamera`, `Care`, `Settings`)
- `src/components/ui.tsx` — matte teal design-system primitives
- `src/api.ts` — API client (Clerk Bearer JWT, timeouts, safe JSON errors, 1 MB chunked uploads for >3 MB files, ephemeral audio upload for Live Camera + Voice)
- `src/text-size.tsx` — account-synced Standard / Large text scale context
- `src/theme.ts` — disclaimer copy (mirrors web `AiDisclaimer` variants verbatim), IST date helpers, tokens
- `scripts/build-release-apk.ps1` — Windows short-path standalone release APK builder
- `eas.json` — EAS build profiles (`preview` APK / `production` AAB)

## Notes / known limits (v1)

- No PHI is stored on-device beyond the Clerk session (SecureStore);
  all health data stays server-side (ADR-0047 follow-up: offline vault).
- Doctor visit summary renders natively on mobile; printable PDF download,
  full JSON account export download, 3D Explain, and spoken voice calls open
  directly in the deployed web app.
- Store publishing (EAS/App Store/Play) and a Clerk production instance
  remain human actions (accounts/credentials).
