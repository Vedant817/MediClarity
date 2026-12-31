# ADR-0051: Emergency Information Card — Data Contract Before Rendering

- **Status:** Accepted as groundwork (2026-12-31, reliability program F09). Rendering/QR publication remains gated on clinical + privacy review.
- **Deciders:** Reliability program (Stage 5), playbook N1–N11

## Context

Plan §8 F09 proposes an optional emergency information card. The risk profile is asymmetric: a card shown to a first responder carries weight, so stale or unconfirmed data is worse than no card. The plan requires an ADR, clinical review, privacy review, and explicit opt-in, and forbids turning the card into emergency dispatch.

## Decision

1. **Default-off, opt-in only.** `FEATURE_EMERGENCY_CARD` defaults off. The card exists only when the account holder explicitly creates and confirms it.
2. **Confirmed data only.** The card contains exactly: owner-confirmed allergies (each with its own confirmation time), current _confirmed_ medications (derived live from the confirmed-medications list — pending mentions never populate the card), an emergency contact, an optional clinician/hospital contact, and specifically selected free-text notes. Unconfirmed extraction never populates the card.
3. **Provenance and unknowns are first-class.** Every card response carries per-section source, the owner's last confirmation time, a stale-medication warning (any confirmed-med change after the card's confirmation), and an explicit `unknowns` list (missing contact, no allergies recorded, etc.). Missing data renders as unknown, never as absence-of-risk.
4. **No rendering/publication in this slice.** This ADR lands the data contract and authenticated API only. There is no printable view, no QR code, and no public/limited-access endpoint until clinical and privacy review accept the usability/disclosure trade-off. Paper copies and screenshots cannot be withdrawn — that warning must ship with any future rendering.
5. **Subject binding follows F01.** Cards are per subject profile, resolved deny-by-default; grantees read under active grants, writes are owner-only.
6. **Not emergency dispatch.** The card supplements — never replaces — emergency-services guidance (112 in India), which remains on every relevant surface.

## Consequences

- Reviews required before rendering: qualified clinical review of card contents wording; privacy review of the QR/limited-access design (token scope, expiry, revocation, no raw health data in QR payload, minimal audit, no vault navigation); usability test of lost-device/expired-QR/offline/revoked scenarios per plan §F09.
- Until those reviews pass, only the authenticated data contract exists (`GET/PUT /api/emergency-card`), flag-gated and inert in production defaults.
