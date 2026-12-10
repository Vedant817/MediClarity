# ADR-0011: Product analytics with a hard event allowlist

- Status: Accepted
- Date: 2026-12-10
- Deciders: Orchestrator (autonomous build)
- Related: T5.6, N5, N9, `docs/security/DATA_FLOW_POLICY.md`

## Context

MediClarity needs product analytics to measure activation, conversion and
retention (P5 T5.6), on a product whose pages show patient lab data. The usual
analytics setup is a client SDK with autocapture, session replay and free-form
event properties. On this product that combination is one careless
`posthog.capture("clicked", { text: "HbA1c 7.9" })` away from sending health data
to a third party, and session replay would record the screen itself.

Constraints: free tier only, no PHI to processors outside the Data Flow Policy,
and no new infrastructure if it can be avoided.

## Decision

1. **No analytics SDK in the browser.** Events are emitted server-side through
   `src/lib/analytics.ts`. Autocapture and session replay do not exist because
   no client script is loaded. A page that shows PHI has no third-party script.
2. **A closed vocabulary.** `EVENT_SPECS` is the only list of events and their
   properties. `validateEvent()` rejects an unknown event, an unknown property,
   a wrong type, an out-of-range number, an unknown enum value, a missing
   required property, and any string the PHI scrubber would rewrite.
3. **No clinical content, ever.** The property list deliberately excludes
   analyte names, values, ranges and free text. This also avoids inferring a
   health condition from behaviour, which is a product decision, not just a
   privacy one.
4. **Pseudonymous people.** The person id is HMAC-SHA256 of the server-side user
   id with `TELEMETRY_HASH_SECRET`; no person properties are set and no raw id,
   email or phone is sent.
5. **Transport is replaceable.** With `POSTHOG_API_KEY` set, events go to the
   PostHog capture API (Cloud free tier by default, self-hosted when
   `POSTHOG_HOST` points there). Without a key, `track()` is a no-op. Tests
   inject a transport and never touch the network.

## Alternatives considered

- **`posthog-js` with autocapture/replay disabled.** Rejected: the guarantee
  would rest on configuration staying correct forever, and the SDK still runs
  on PHI pages.
- **Self-host PostHog now.** Rejected for this phase: ClickHouse + Kafka + Redis
  is a large ops burden for a solo founder; the capture API keeps the vendor
  swappable. Revisit in P9 if volume justifies it.
- **No analytics.** Rejected: activation and conversion cannot be measured, and
  the P6 monetization work needs those funnels.

## Consequences

- Client-side interactions (a click) need a server route or server action to be
  counted. That is acceptable: the funnels in `docs/analytics/FUNNELS.md` are
  process-level (report processed, trend viewed), not click-level.
- No heatmaps or session replay. If they are ever wanted, they must be excluded
  from every PHI page and require a new ADR.
- Adding an event or property is a code review of the allowlist, which is the
  point.
