# Abuse controls for the free tier

_Last updated: 2026-12-26 (T2.18). Code: `src/lib/abuse-controls.ts`,
`src/data/disposable-email-domains.json`. Tests:
`tests/abuse-controls.test.mjs`._

Free-tier abuse is mostly automated account creation and scripted ingest
hammering. This module is the policy layer for those gates; it does not yet
wire itself into any route (see "Integration points"). All thresholds below
are **proposed** starting values, not measured production policy.

## Rules

- **Verified, permanent email only.** `evaluateEmailForFreeTier` fails
  closed: a missing/malformed address, `emailVerified !== true`, or a
  disposable domain each deny. Identity (the address and its verification
  state) must come from the auth provider (Clerk) server-side; callers pass
  the values in, this module never trusts a client-supplied flag of its own.
- **Disposable domains are blocked exactly and by parent domain.**
  `isDisposableEmail` checks the address domain and every parent suffix, so
  `sub.mailinator.com` is blocked by the `mailinator.com` entry while
  `notmailinator.com` and `mailinator.com.evil.com` are not. Matching is
  case-insensitive and ignores surrounding whitespace and a trailing dot.
- **Velocity limits run on hashes, never raw signals.** Callers hash the IP
  and device id with `hashClientSignal` (HMAC-SHA256 under a server secret)
  and pass only the hex digest to `evaluateVelocityLimit`. Raw IPs and raw
  device ids never enter velocity keys, logs, or audit records through this
  module. `hashClientSignal` throws on an empty value or secret rather than
  returning something a caller could mistake for a hash.
- **Turnstile fails closed when configured.** `verifyTurnstileToken` posts
  to Cloudflare's siteverify endpoint and accepts only an HTTP 2xx response
  whose `success` field is exactly `true`. Missing token, HTTP errors,
  timeouts, network errors, and malformed bodies all deny. Results carry
  only `ok`/`reason` - never the token, secret, or upstream payload.
- **Nothing logs the inputs.** No function in this module logs at all, and
  denial messages are generic constants that never echo the email, IP,
  device id, token, or secret.

## Proposed velocity thresholds

`DEFAULT_VELOCITY_POLICY` in `src/lib/abuse-controls.ts`:

| Gate                           | Proposed limit | Window   |
| ------------------------------ | -------------- | -------- |
| Signups per hashed IP          | 5              | 1 hour   |
| Accounts per device-token hash | 3              | 24 hours |
| Ingest attempts per hashed IP  | 10             | 1 hour   |

"Proposed" means: picked to stop obvious scripted abuse without punishing a
household sharing one NAT address, and to be revisited once real signup and
ingest telemetry exists. All applicable signup rules are checked before any
counter is incremented, so a denied attempt consumes no budget. A missing
hashed signal denies (`MISSING_SIGNAL`) rather than skipping the gate.

`InMemoryVelocityStore` is the reference store: fixed windows anchored at
the first hit per key, LRU eviction, and a hard `maxEntries` cap (default
10,000) so a flood of distinct keys cannot grow memory without bound. It is
per-process only - correct for a single instance and for tests, not a
multi-instance production control (see "Known limitations").

## Disposable-domain list: source and licensing

`src/data/disposable-email-domains.json` is a curated starter blocklist of
roughly one hundred well-known disposable-email domains (Mailinator,
Guerrilla Mail, Yopmail, Temp Mail, TrashMail and similar), vendored as a
sorted, lowercase, deduplicated JSON array.

Provenance: the upstream reference list is
`disposable-email-domains/disposable-email-domains` on GitHub, published
under **CC0-1.0** (public domain dedication). This vendored file is a small
curated subset of well-known entries in that tradition, kept short and
reviewable; it is not a generated copy of the full upstream list.

Refresh process: periodically (proposed: quarterly, or when abuse reports
cite a new domain) replace the file wholesale from the upstream CC0 list,
then re-run the sort/dedupe/lowercase checks in
`tests/abuse-controls.test.mjs` and the full test suite. Domains seen in
the wild that the upstream list misses are added only after confirming the
service is genuinely disposable - never guessed brands.

## Turnstile human-action setup

1. A human creates a Turnstile widget for the signup (and, if desired,
   ingest) forms in the Cloudflare dashboard and stores the **secret key**
   in the deployment secret store as `TURNSTILE_SECRET_KEY` (validated by
   `src/lib/env.ts`; never in the repo, never client-visible). This is a
   human action - agents do not create Cloudflare accounts or widgets.
2. The site key is public and goes in the form widget only.
3. Until the secret is configured, verification is skipped in
   non-production (`{ ok: true, skipped: true, reason: "not_configured" }`)
   for local development. In production, or when a caller passes
   `requireInProd: true`, a missing secret denies
   (`{ ok: false, reason: "missing_secret" }`).
4. Callers pass a fresh widget token per attempt plus, optionally, the
   hashed IP (`remoteIpHash`, from `hashClientSignal`). Tokens are
   single-use server-side; a verification failure should prompt a new
   widget challenge, not a retry with the same token.

## Integration points (not yet wired)

Proposed wiring, for a follow-up change in the owning routes:

- **Signup / free-tier activation:** derive the verified email from Clerk
  server-side, run `evaluateEmailForFreeTier`, then
  `evaluateVelocityLimit` with `kind: "signup"`, the hashed IP, and the
  device-token hash, then `verifyTurnstileToken`. Denials return the
  generic message only.
- **Ingest (`/api/ingest` and siblings):** before spending OCR/LLM budget,
  run `evaluateVelocityLimit` with `kind: "ingest"` and the session user's
  hashed IP; keep Turnstile for anonymous ingest surfaces only.
- **Store:** swap `InMemoryVelocityStore` for a shared durable store behind
  the same `VelocityStore` interface (counts keyed by the same hashed keys
  with the same windows) once more than one instance serves traffic.

## Known limitations

- The in-memory store is per-process: limits are exact per instance and
  approximate across a fleet, and they reset on restart.
- Fixed windows allow a burst of up to 2x the limit across a window
  boundary. Sliding windows need a store that exposes timestamps.
- The disposable list is a starter subset; determined abusers use domains
  it does not list. Domain blocking complements, and never replaces,
  email verification and velocity limits.
- Turnstile verifies a browser challenge; it does not authenticate the
  user or prove email ownership - that stays with Clerk verification.
