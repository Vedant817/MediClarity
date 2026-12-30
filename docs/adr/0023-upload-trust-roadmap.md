# ADR-0023: Upload trust slice shipped; family profiles, numeric OCR confidence, perspective/crop, background notify, resumable onboarding deferred

- Status: Accepted
- Date: 2026-12-13
- Phase/Task: Goal 5/7 (Core UX, Upload, Extraction Trust)

## Context

Goal 5/7 scenario audit (2026-12-13) against shipped code:

| Scenario                           | Before                     | This slice                                                                                                                                                                                                                                                                              |
| ---------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HEIC photos                        | rejected (not allowlisted) | allowlisted + magic-checked; transcoded to JPEG at strip **where the sharp build has libheif/libde265 — bundled builds don't (measured Clinical delta-goal5a F1), so decode failure surfaces as coded 422 `HEIC_DECODE_UNAVAILABLE` with a convert-to-JPG remedy, never an opaque 500** |
| Password PDFs                      | generic OCR failure        | explicit 422 `PASSWORD_PROTECTED` with remedy text                                                                                                                                                                                                                                      |
| Duplicate uploads                  | re-stored/re-processed     | sha256 dedupe per user, returns existing report                                                                                                                                                                                                                                         |
| Non-lab documents                  | silent empty report stored | explicit 422 `NOT_A_LAB_REPORT`, upload destroyed, quota released                                                                                                                                                                                                                       |
| Wrong-person reports               | undetected                 | printed-name vs profile mismatch flag + banner                                                                                                                                                                                                                                          |
| Pregnancy/pediatric/elderly ranges | printed ranges shown bare  | sensitivity flags + banner (ranges still strictly printed)                                                                                                                                                                                                                              |
| Sample before signup               | behind auth only           | public `/sample` + landing CTA                                                                                                                                                                                                                                                          |
| Client image prep                  | none                       | orientation bake + downscale to 2400px via canvas                                                                                                                                                                                                                                       |

## Deferred (with triggers)

1. **Resumable/chunked upload** — SHIPPED (2026-12-13):
   session protocol (`POST /api/uploads/sessions`, chunk PUTs,
   status GET, complete-assemble+validate), chunks in Mongo
   (beta-scale store; object-store staging can replace it without
   protocol change), ingest accepts `{uploadSessionId}` JSON and
   runs the identical pipeline; client sends 1 MB chunks with
   progress and resumes from a localStorage session key after
   refresh/network drop (same browser + same file fingerprint).
   Limitations: resume is per-browser (localStorage), sessions
   expire after 24 h, progress/notify is in-page only (no background
   push notification yet - the async job + polling pattern from P3
   remains the notify path). Integration-tested lifecycle incl.
   cross-user 404s and incomplete-assembly 409.
2. **Extraction confidence + source-region highlight** — span capture
   and canvas overlay SHIPPED (2026-12-13); provenance tiers
   (text/ocr/corrected) shipped same day. Remaining: numeric OCR
   confidence scores (the production OCR path returns markdown/text
   without per-value scores to propagate honestly). Trigger: an OCR
   path that returns per-value confidence.
   Update 2026-12-26: trigger still unmet - the production Mistral
   OCR path returns markdown/text with no per-value scores, so
   numeric confidence cannot be propagated honestly today. The
   shipped tiers (text/ocr/corrected) plus span capture remain the
   provenance surface; the trends page now shows the same tier
   caption as reports (parity fix). Revisit when an OCR path
   returns per-value scores.
   Correction (item 3) shipped ahead of this because it needs no
   provenance plumbing.
3. **One-tap correction with edit history** — SHIPPED (2026-12-13):
   `PATCH /api/reports/[id]/labs/[labId]` (strict schema: value/unit
   only - client-supplied ranges are rejected, re-normalization always
   uses the PRINTED fields), append-only `LabCorrection` log, inline
   edit UI on the report page with edited-count badges. Integration
   tests cover owner/cross-user/unauthenticated/range-injection.
   Remaining in this item: none for v1; source-region highlight (item 2)
   shipped separately (span capture + canvas overlay).
4. **Family profiles**: needs a consent model (who may view whose
   reports, adult vs dependent, revocation) — a product/legal design
   decision, not just code. Trigger: post-launch family milestone.
5. **Perspective correction + manual crop**: needs client CV (corner
   detection) for perspective, and a crop UI for manual crop;
   measured photo_skew recall (full-set 0.42) bounds the benefit —
   revisit if skew/photo targets become launch-blocking. What ships
   today: orientation bake + downscale (prepare/stitch paths) and the
   coded HEIC remedy (Trade-offs below) cover the common phone cases.
   Update 2026-12-26: manual crop SHIPPED (single-photo path): drag
   rectangle on the upload preview (fraction-based geometry in
   src/lib/image-crop.ts, unit-tested), cropped region uploads via
   canvas + the normal prepare path; reset returns to full frame.
   Auto perspective warp remains deferred: client corner detection
   plus a megapixel JS warp is unverifiable here and the ADR's own
   trigger (skew targets launch-blocking) is still unmet - users
   can now crop skewed edges out manually instead.
6. **Background processing + notify-when-done**: ingest is a single
   synchronous POST (in-page progress only, measured TTFV 13.4 s
   unthrottled / 19.5 s Slow-4G on the synthetic staging path).
   There is no async job or poller in `src`; notify needs the
   Valkey/BullMQ job migration (target architecture §5.2, P3) plus a
   delivery channel (verified email domain HA-009, or push). Trigger:
   async ingest migration; until then the synchronous ceiling is the
   honest behaviour (a notify promise without a job behind it would
   be fiction).
7. **Resumable onboarding**: first value needs no account state (the
   public `/sample` report runs pre-signup), and signup itself is
   Clerk-hosted (redirect-based; mid-signup state lives with Clerk,
   not us). Post-signup, the resumable chunk upload already survives
   refresh/tab-close/expiry (item 1). Trigger: a custom email-first
   signup or multi-step profile completion we own end-to-end.
   Update 2026-12-26: the substance that exists is already resumable
   - the onboarding goal picker persists server-side
     (UserPreference.onboardingGoal via /api/onboarding, integration-
     tested) and the first-run card is data-derived (shows until the
     first report exists), so refresh/device changes resume correctly.
     No owned multi-step signup/profile flow exists to resume; the
     trigger stands as written.

## Trade-offs

- HEIC handling via sharp re-encode also strips metadata (shared
  path with EXIF strip) at the cost of one generation loss (q92) on
  phone photos; originals are never stored for images either way.
  Where the deployment's sharp build lacks libde265, HEIC uploads
  get the coded 422 remedy instead of conversion — full HEIC support
  requires a libheif-enabled sharp build on the host.
- Dedupe by exact byte hash: re-encoded copies of the same photo
  (client downscale) hash differently and are not deduped — accepted;
  perceptual hashing is a follow-up if duplicate complaints appear.
- Index migration: DBs that built the sparse-unique `fileHashIndex`
  (commit 1199072 window) must drop it once before the partial index
  (`fileHashPartialIndex`) can build - MongoDB raises IndexOptionsConflict
  instead of replacing differing options. Fresh DBs are unaffected.
- Wrong-person flag is conservative (shared name token = no flag):
  false negatives (same first name, different person) are accepted
  over false alarms on family-shared names.
