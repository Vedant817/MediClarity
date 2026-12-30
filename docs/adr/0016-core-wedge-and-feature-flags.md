# ADR-0016: Core wedge lock and secondary-feature flags

- Status: Accepted
- Date: 2026-12-11
- Phase/Task: P6 wedge (Goal 2/7 gap E)

## Context

MediClarity's fundable wedge is narrow: a patient uploads a messy Indian lab
PDF/photo, gets accurate source-linked structured results, tracks values over
time (trends), and shares a doctor packet. Monetization follows the wedge:
free tier, Pro paywall after report #2 (trends/share unlock), chronic retest
reminders (thyroid, HbA1c, lipids, Vit D/B12, CBC, kidney/liver) as the
retention loop. Everything else — voice, appointments/scheduler, medication
interaction check, record chat, B2B Lab API (`/api/v1/structure`) — is
secondary. Secondary surfaces previously had no uniform off-switch: a bad
secondary deploy could degrade the wedge with no config-only remedy, and
there was no written inventory of which surfaces are wedge vs secondary.

## Decision

1. **The wedge is never flag-gated:** upload/ingest, structured results,
   trends, share links, doctor packet, paywall, and retest reminders ship
   whenever the app boots.
2. **Secondary surfaces sit behind env flags** (`src/lib/features.ts`,
   default on = current behavior): `FEATURE_VOICE`, `FEATURE_APPOINTMENTS`,
   `FEATURE_MEDICATIONS`, `FEATURE_RECORD_CHAT`, `FEATURE_LAB_API`. Each
   gated API handler returns `404 {error:"feature_disabled",feature}` when
   its flag is `"false"` — no deploy needed to disable a surface in prod.
   Flag checks run before auth, so flag state is observable unauthenticated
   (404 disabled vs 401 enabled); no data is exposed by this and it is
   accepted explicitly.
3. **Flags are server-side only today.** UI navigation hiding via public
   env is a follow-up; the API gate is the enforcement point (a hidden link
   is cosmetic, the 404 is the control).
4. Full inventory: `docs/architecture/CORE_WEDGE.md`.

## Alternatives considered

1. Delete secondary features — why not: they are built, tested, and
   production-grade behind their own suites; the wedge-lock goal is that
   they never degrade the core path, not that they vanish. Flags achieve
   the isolation without discarding working surface.
2. Per-route ad-hoc env checks — why not: five scattered conventions would
   drift; one module + one schema block is auditable (and test-pinned).
3. Default secondary flags OFF — why not: that changes shipped behavior
   silently and breaks existing user journeys; the flag exists as an
   incident lever, defaults preserve the current product.

## Trade-offs

Gain: a credible wedge story for fundability, an incident lever per
secondary surface, and a forcing function that new features declare
wedge-vs-secondary at design time. Cost: five more env knobs ops must
understand; UI links remain visible while APIs 404 if a flag is flipped
(acceptable: the flip is an incident action, and the follow-up adds
public-env UI hiding).

## Drawbacks / risks

- Flag-off still leaves worker-side voice infra reachable via the
  Cloudflare worker (its own surface); the API gate stops new sessions,
  in-flight sessions wind down naturally.
- Flags default ON, so they do not by themselves prove secondary surfaces
  are healthy — health comes from their suites + `/api/health` (gap F).

## Reversibility (cost to undo)

Cheap: remove the guards and flags; no schema or data depends on them.

## Follow-ups (tasks/findings created)

- UI navigation hiding from public-env mirrors of the flags (P6 polish).
- Any new secondary feature must declare its flag (or wedge status) in its
  ADR before building.
