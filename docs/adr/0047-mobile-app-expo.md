# ADR-0047: Mobile App (Expo React Native in `mobile/`)

- **Status:** Accepted (2026-12-29, founder-directed)
- **Deciders:** Vedant Mahajan (founder)

## Context

Playbook T10.8 calls for an Expo mobile app (`apps/mobile`) so patients can use every feature from their phones. The repo has **not** done the T3.0 monorepo restructure: the Next.js app still lives at the repo root and there are no npm workspaces, so `apps/mobile` would imply a workspace migration this task does not need. Founder directive (2026-12-29): build the React Native app, run it on the installed Android emulator, and put it (and the web app) through the same live-QA loop as the web product (AgentMail account, toughest-scenario exercise, bug-fix-verify).

The web app's booking/cancel/reschedule flows are Next server actions, which native clients cannot call reliably (RSC action framing). The mobile app therefore needs a thin REST twin for appointments.

## Decision

1. **Location/stack:** standalone Expo (SDK 58) + TypeScript project in `mobile/` at repo root, its own `package.json`/`node_modules` (not a workspace member). Root `tsconfig.json` excludes `mobile/` so root typecheck/build stay scoped to the web app; root eslint already only lints `src`/`scripts`.
2. **Auth:** Clerk via `@clerk/clerk-expo` with `expo-secure-store` token cache, same Clerk application/instance as web. The API client sends the Clerk session JWT as `Authorization: Bearer …`; the server derives identity via `auth()` exactly as for web (no client-supplied userId anywhere, N6).
3. **Surface parity:** native screens for dashboard, reports (list/detail/lab correction), upload (document picker + camera capture via `expo-image-picker`), chat, trends, medications, learn, appointments (list/book/cancel/reschedule against the new REST route), care direction (triage), reminders, voice session shell, Lab API keys, profile, and settings (consent, export, sign-out, account deletion). Every patient-facing AI surface carries the information-only disclaimer (N4); emergency copy comes from the same deterministic server paths (N1/N11).
4. **REST appointments:** `GET|POST|PATCH /api/appointments` mirrors `src/actions/appointment.ts` semantics exactly (same zod schema, slot-availability check, conditional scheduled-only transitions, tenant repositories). Classified in middleware `routeAuthenticatedApi` (401 in-route) and inventoried in ROUTES.md (row 67).
5. **Local storage:** no PHI vault in v1. PHI stays server-side (existing encryption/erasure pipelines apply unchanged); the device stores only the Clerk session (SecureStore) and non-PHI preferences (e.g., text size) in AsyncStorage. This deviates from T10.8's SQLCipher vault — see Trade-offs.
6. **Config:** API base URL via `EXPO_PUBLIC_API_URL` (Android emulator → `http://10.0.2.2:3101`; production → deployed origin). Publishable Clerk key via `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`. No secrets in the mobile bundle (publishable keys only).
7. **Doctor packet / 3D Explain on mobile:** packet content renders natively from the same labs+summary payload (jsPDF generation stays web-side); 3D Explain shows the same Pro gate copy as web. Native PDF rendering is a follow-up, not a v1 blocker.

## Alternatives considered

1. **`apps/mobile` inside an npm-workspaces monorepo (playbook target state).** Rejected for now: requires the T3.0 root restructure (moving the Next app), a large risky diff unrelated to shipping mobile. Recorded as follow-up.
2. **WebView wrapper around the deployed web app.** Rejected: no native camera/upload ergonomics, fragile Clerk cookie handling in WebViews, and it would not satisfy "React Native app" or offline-shell goals.
3. **Server-action calls from RN over RSC framing.** Rejected: brittle to build hashes and Next internals; the REST twin is ~150 lines mirroring tested action logic.
4. **SQLCipher offline vault now (T10.8 as written).** Deferred: adds native crypto dependencies to the first build; server-side-only PHI keeps erasure/export semantics identical to web and avoids a second PHI store to audit. Revisit when offline reading is a requirement.

## Trade-offs

- Two auth transports (cookies on web, Bearer JWT on mobile) against one server identity path — verified empirically (mobile token → `/api/user-data` 200, wrong/expired token → 401).
- Mobile feature parity is API-bound: anything web-only without a JSON route (server actions, client-side jsPDF packet) needs either a REST twin (done for appointments) or a native re-render (packet content, source-span quote instead of canvas highlight).
- Standalone `mobile/` duplicates a small amount of display logic (disclaimer copy constants); server remains the safety authority.

## Drawbacks / risks

- Clerk dev-instance AVD/emulator friction (device trust, bot protection) may require satellite/redirect config; email+password flows avoid redirects and are the v1 path.
- Expo Go–style development uses the dev server on the LAN/emulator host mapping (`10.0.2.2`); a wrong `EXPO_PUBLIC_API_URL` is the most likely first-run failure and surfaces as explicit network errors in-app.
- Store publishing (Apple/Google accounts, EAS) remains a human action (HA) per playbook §3.9; this ADR covers the buildable, emulator-verified app, not store submission.

## Reversibility

High: `mobile/` is additive; deleting it (and the REST appointments route, which is independently useful) restores the prior tree. Root tsconfig exclusion is one line.

## Follow-ups

- T3.0 monorepo: move to `apps/mobile` + shared `packages/sdk-ts` API client (T10.8).
- Offline encrypted vault + biometric unlock (T10.8) when offline reading is required.
- Push notifications (no PHI in payload), Health Connect wearables (T10.7), ride-along Maestro e2e in CI.
- EAS builds + store submission (HA: developer accounts).
