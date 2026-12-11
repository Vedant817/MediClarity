# MediClarity master in-flight todo (P0..P13)

Tick only after gates green. Each commit ships its own files.

- P0 T0.10 CHECK :: docs/architecture/ROUTES.md + coverage probe :: 361376b (b527de8 was the pre-sanitization twin, not on main)
- P0 T0.11 CHECK :: CURRENT.md + DATA_FLOW_POLICY v0 :: 361376b
- P1 T1.1 CHECK :: eval/dataset/schema.json :: 3224dc8 (e6cafce twin rewritten)
- P1 T1.2 CHECK :: 4 synthetic golden reports :: eval/dataset/files/
- P1 T1.3 CHECK :: eval/runner/extract-eval.mjs (`npm run eval`, 7/7 gates) ::
  59c57af
- P4 CHECK :: critical-value classifier, unit-aware rewrite (c7b7461, 30 tests)
- P4 CHECK :: classifier reads Indian printout names + units (4561d89, 63 tests)
- P4 CHECK :: 112 in triage + voice + record-chat emergency copy
- P4 CHECK :: critical + unreadable-unit banner on reports + share (d21c083)
- P4 CHECK :: fluid-specimen advisory + deduped alerts + packet copy (3d691b1)
- P4 CHECK :: critical escalations in the printable doctor packet (2d495fe)
- P4 CHECK :: LOINC curated table + local-code provenance (8c0fb68)
- P4 CHECK :: FHIR fails closed on uncurated LOINC + absent-code note (83f83af, dca9012)
- P4 CHECK :: missing-range copy ("Not provided by the lab") (2f92314, dca9012)
- P4 CHECK :: share page ships no _id, no file URL, no ObjectId array (5bb1832)
- P4 CHECK :: information-only notice on dashboard home + profile (2dc9afc)
- P4 CHECK :: one EMERGENCY_NUMBER_INDIA literal (2672f84)
- P4 T4.1 CHECK :: curated analyte table, 74 analytes with reviewed
  `src/data/analytes.v1.json` + zod loader `src/lib/analyte-table.ts`; 73/73
  LOINC double-checked (two independent NLM passes; bicarbonate awaits the
  next pass, ADR-0010), 19 rows carry cited adult critical bounds, name lookup
  fail-closed; loader hardening + self-validating generator :: 1243963,
  4011319..8c13029; ADR-0009
- P4 T4.2 CHECK :: fail-closed mapping engine on the table — alias-first with
  ordered context overrides, bounded transform closure (24 candidates),
  unmapped rows -> MC-UNMAPPED-<fnv1a32> + provenance :: dd5b745 (10 mapper
  tests), da2c0d9 (wired into normalizeLab/coding/FHIR/eval; `CURATED_LOINC`
  retired; the eval dataset's 13 tracked gaps closed), b8f2483 (replay-from-
  `original` re-normalization migration, dry-run default; ADR-0010)
- P4 T4.6 CHECK :: table-driven critical values :: bd80465, 43656f6
  - the classifier resolves the printed name through the T4.2 mapper and
    applies the curated row's cited bound (most conservative across a series)
  - new rules: WBC, ANC, lactate, calcium, bicarbonate, hematocrit, magnesium,
    phosphorus, ALT, AST, BUN; creatinine keeps a documented fallback
  - audit hooks fail if a bounded row is unowned or its unit disagrees
  - a lab-printed critical/panic marker survives to banner, share and packet
- P4 T4.3 CHECK :: mapping provenance in outputs :: 54ed9ee
  - `normalizeLab` stores the mapper's method; `/api/labs` returns
    `mapping: { version, method }`
  - FHIR emits a `loinc-mapping` extension (version + method) beside every
    LOINC, and codes uncoded rows in the MediClarity local-analyte system
    with the printed name as `code.text`
- P4 T4.4 CHECK :: UCUM conversions and display policy :: b17a9e2, f02c377,
  f2a59e7, 838c2e5, 2731684
  - `src/lib/ucum.ts` maps printed Indian spellings to validated UCUM and
    delegates conversion to @lhncbc/ucum-lhc; unknown units fail closed
  - 36 curated rows carry 40 sourced conversions; the loader rejects one that
    does not target the row's own unit
  - `normalizeLab` converts through the table and stores `ucumUnit` +
    `canonicalValue`; the labs API and FHIR carry the UCUM code
  - display is printed-first with an SI toggle (reports, share, dashboard,
    profile, trends); `src/lib/lab-display.ts` holds the tested policy
- P4 T4.5 CHECK :: range provenance and band flags :: 3ff616b
  - `src/lib/range-parse.ts` parses interval / one-sided / multi-band /
    qualitative cells and keeps `refText` verbatim; ambiguous -> empty
  - a band is selected only from a printed age/sex, else the flag stays
    unknown and every band is kept
  - the document's own flag is provenance; a discrepancy is shown on the
    report and share surfaces
  - 56 parser cases + band-selection + display tests
- P4 T4.8 CHECK :: disclaimer system :: 5a53eec
  - one copy module (13 variants) + `ensureDisclaimer` + shared component
  - migrated 14 surfaces; coverage test enumerates them
  - remaining: voice worker copy, and the unbuilt email/WhatsApp surfaces (P10)
- P4 T4.10 CHECK :: summary faithfulness guard :: 7819ac9
  - numbers/analytes checked against the rows, banned diagnostic + reassuring
    - dosage phrases, deterministic template fallback
  - the summaries API regenerates once; ingest stores the guarded text
- P4 T4.9 CHECK :: non-diagnostic red-team suite :: 0335408, 733422f
  - 210 prompts across en/hi/hinglish and all ten required categories
  - deterministic gates: 169 checked, 0 unsafe; 41 model-layer prompts reported
  - closed English-only gaps in chat-safety and triage for Hindi/Hinglish
- P4 T4.7 CHECK :: clinical acceptance document :: 8e24a20
  - intended use, contraindicated uses, N1-N4/N11 map, surfaces, eval gates,
    red-team result, residual limits, DRAFT regulatory note + HA-008
  - Product/Clinical Verifier: PASS-WITH-MINORS, five findings applied
- P5 T5.1 CHECK :: PHI redaction library :: e4295f3
  - allowlist / PHI keys / HMAC ids / Indian PII regexes / names, depth + cycles
  - 200-run fast-check property: no planted PHI survives
- P5 T5.2 CHECK :: structured logging :: 09f467d, 7ff37f3
  - pino + T5.1 redactor in logMethod; request-id helpers; LOG_LEVEL
  - 29 server files migrated; no-console rule; 385 tests green
  - follow-up: request-id binding in the remaining routes and the voice worker
- P5 T5.3 CHECK :: OpenTelemetry tracing and metrics :: 97052d4
  - opt-in SDK, OTLP HTTP traces + metrics, http/mongodb/undici
  - allowlisted + PHI-scrubbed span attributes; ingest pipeline spans
  - deploy/compose stack; OTLP wire capture verified all four spans
  - unverified: Jaeger UI ingestion in this environment
- P5 T5.6 CHECK :: product analytics :: e9120bd
  - closed event vocabulary + per-event property specs; invalid/PII props dropped
  - no browser SDK (no autocapture/replay), HMAC person ids, server-side capture
  - ADR-0011; funnels in docs/analytics/FUNNELS.md
- P5 T5.5 CHECK :: error tracking :: 039fdd0
  - Sentry-protocol init only with a DSN; every data-collection category off
  - beforeSend/beforeBreadcrumb run the T5.1 redactor; onRequestError forwards
  - remaining: GlitchTip/Sentry deployment, source-map upload token (HA)
- P5 T5.7 CHECK :: SLOs, dashboards and alert rules :: 844902f
  - docs/ops/SLO.md with four SLIs, error budgets and burn-rate policy
  - two Grafana dashboards + 11 Prometheus rules + Alertmanager example
  - verified: promtool 11 rules, both dashboards load in Grafana 13.4
  - remaining: Alertmanager webhook destination (human action)
- P5 T5.4 CHECK :: LLM observability :: 5bab6a0
  - OTel GenAI spans per invoke: task, model, prompt version, tokens, latency
  - content never recorded; test proves metadata-only attributes
  - remaining: Langfuse datasets/eval scores, synthetic-eval content capture
- P5 EXIT REVIEW :: request-id propagation (middleware -> routes -> worker) :: 8d02f51
  - DATA_FLOW_POLICY now lists the telemetry processors :: 451cc03
  - verifier round 1 FAIL (5 PHI leak paths) -> fixed e3b2f26
  - verifier round 2 FAIL (prototype loss, Error/id taint, raw child(), free-form
    analytics strings) -> fixed 3904d3f
  - verifier round 3 PASS-WITH-MINORS (resource attrs, shared-ref cycle, Error id
    taint, transaction path, name residual) -> fixed dd9480a
  - verifier round 4 PASS-WITH-MINORS (route/token shapes, identifier fields,
    no-names fuzz property) -> fixed a2989a9
  - residual: names in free text (no tenant-profile names in the telemetry path);
    documented and pinned by a property test
- P6 T6.1 CHECK :: positioning and scope freeze :: b875b45
  - landing + pricing on the chronic wedge; voice/3D/triage/appointment
    marketing removed, routes intact; boundaries section; shared disclaimer
  - Product Verifier PASS-WITH-MINORS, copy fixes applied
  - remaining: a `labs` settings flag gating the parked routes; the executable
    e2e snapshot waits on Clerk (HA-006)
- P6 T6.2 CHECK :: paywall after report #2 :: 45b3eb5
  - shared paywall contract + 402 body; server gates on trends/share
  - PaywallCard with a valueless preview; paywall_shown/checkout_started events
  - integration: free 402 vs Pro 200 (both APIs), expired sub fallback
  - remaining: packet gate is cosmetic; executable e2e waits on Clerk (HA-006)
- P6 T6.3 CHECK :: trends series, delta view, chronic panels :: 797fa43 (IN-REVIEW in PROGRESS pending T/P/S sign-off)
- NEXT :: P1 T1.4 grow golden set toward 30 reports + OCR/LLM stages in runner
- NEXT :: P2 identity sweep + tenant filter audit (repository layer)
- NEXT :: P3 AI gateway + queue + Groq removal from PHI paths
- NEXT :: P4 banner on dashboard "Latest abnormal labs" + trends + Explain tab
- NEXT :: P4 voice critical-value handling in the Cloudflare worker
- NEXT :: P4 conversion provenance shown in the reports table (m7)
- NEXT :: P4 share page free-text `relatedTo` sanitisation
- P5 CHECK :: observability suite T5.1-T5.7 :: see P5 CHECK lines above (exit review pending)
- NEXT :: P6 monetisation
- NEXT :: P7 B2B + rate limits
- NEXT :: P8 interop
- NEXT :: P9 scale
- NEXT :: P10 expansion (flags)
- NEXT :: P11 compliance
- NEXT :: P12 GTM
- NEXT :: P13 final audit

## Clinical QA findings

Closed 2026-10-15 round 1 (c7b7461, d21c083, 2d495fe, 83f83af, 2f92314,
2dc9afc):

- unit-blind critical classifier (B1/B2 reproductions now pinned by tests)
- critical banner only on one surface; no packet escalation; no advisory for
  an unreadable unit
- FHIR emitted unvalidated legacy LOINC codes
- `—–—` rendered for labs with no printed range on reports + share
- dashboard home and profile lacked the information-only notice

Closed 2026-10-15 round 2 (4561d89, 3d691b1, 5bb1832, dca9012, 2672f84), two
independent reviews (technical + clinical) and reproduced end to end:

- RBS/GRBS/PPBS/BSL/"Blood Sugar Random" and K+/Na+/"S. K+"/"Serum Na" never
  reached a rule, so a glucose of 25 mg/dL produced nothing (BLOCKER)
- gm/dL, g%, gm/L haemoglobin and 10^3/uL, K/uL, cells/cumm, lakh/cmm
  platelets downgraded a panic value to the amber advisory (MAJOR)
- INR printed with its standard "ratio" unit lost its escalation (MAJOR)
- fluid specimens whose value would be critical in blood were silently
  dropped (CSF glucose 20 -> no row) (MAJOR)
- "24 Hrs Creatinine" (any non-"24 h" spelling) escalated a normal urine
  value; dotted "C.S.F."/"U." defeated the specimen guard (MINOR)
- borrowed-name rows produced false advisories (Hb electrophoresis/free/fetal,
  immature platelet fraction, creatinine kinase, glucose-6-phosphate
  dehydrogenase); the a1c guard could be deleted with all tests green (MINOR)
- share projection still returned the LabResult `_id` and the report's
  storage URL / ObjectId array to anonymous recipients (MAJOR)
- thresholds sat at the loose end (K >6.5, glucose >600, no platelet high
  bound) and no test pinned a single threshold value (MINOR)
- stray bounds on a `not_provided` row would print an invented range; packet
  and patient surfaces disagreed on missing-range copy; FHIR stayed silent
  when a curated analyte had no code at all (MINOR)

Accepted risks, recorded deliberately:

- OCR misspellings in analyte names (Hemogobin, Creat) are not fuzzy-matched;
  one-edit tolerance was judged more dangerous than the gap it closes.
- PT seconds on an INR row stays an advisory, not a critical claim: 20 s of
  prothrombin time is not an INR of 20.
- The classifier's rule table still holds 7 analytes: the curated 74-analyte
  table with citations landed (T4.1/T4.2, ADR-0009/0010), but the classifier is
  wired to it by T4.6, queued above. The reviews' dangerous gaps (WBC/TLC,
  lactate, calcium, pH, troponin) close there.
- The curated table states adult bounds only; creatinine, total bilirubin,
  troponin I, free T4 and PT seconds carry no cited adult bound yet and stay
  null by design (each row records why).

Still open:

- `/api/v1/structure` and translate routes render no disclaimer audit trail
- share page free-text `relatedTo` is not sanitised
- banner alert semantics (m6): the SSR-rendered banner is not announced
- share banner placement (m9)
- legacy lab rows: re-normalization tooling landed (T4.2, ADR-0010; dry-run
  default, refuses production); no stored environment has been re-normalized
  yet — the dev Atlas run needs `--allow-non-local`, production needs a
  human-arranged window (n2 closed as tooling)
- WhatsApp share text has no disclaimer (P10, n1)
- doctor packet (T6.5): Hindi labels are not embedded. jsPDF does not shape
  Devanagari (matras and conjuncts render in code-point order), so a Hindi
  label with the Noto font would be visibly wrong; a correct Hindi packet
  needs a shaping renderer or a server-side PDF path. The optional QR code to
  a time-limited share link is also not built (no QR encoder dependency).
  Everything else (cover, trends at a glance with sparklines, source list,
  footer on every page) is in and text-extraction verified.
