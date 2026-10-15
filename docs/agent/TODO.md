# MediClarity master in-flight todo (P0..P13)

Tick only after gates green. Each commit ships its own files.

- P0 T0.10 CHECK :: docs/architecture/ROUTES.md + coverage probe :: b527de8
- P0 T0.11 CHECK :: CURRENT.md + DATA_FLOW_POLICY v0 :: b527de8
- P1 T1.1 CHECK :: eval/dataset/schema.json :: e6cafce
- P1 T1.2 CHECK :: 4 synthetic golden reports :: eval/dataset/files/
- P1 T1.3 CHECK :: eval/runner/extract-eval.mjs (`npm run eval`, 4/4 gates) ::
  20225af^
- P4 CHECK :: critical-value classifier, unit-aware rewrite (c7b7461, 30 tests)
- P4 CHECK :: 112 in triage + voice + record-chat emergency copy
- P4 CHECK :: critical + unreadable-unit banner on reports + share (d21c083)
- P4 CHECK :: critical escalations in the printable doctor packet (2d495fe)
- P4 CHECK :: LOINC curated table + local-code provenance (8c0fb68)
- P4 CHECK :: FHIR fails closed on uncurated LOINC (83f83af)
- P4 CHECK :: missing-range copy ("Not provided by the lab") (2f92314)
- P4 CHECK :: information-only notice on dashboard home + profile (2dc9afc)
- NEXT :: P1 T1.4 grow golden set toward 30 reports + OCR/LLM stages in runner
- NEXT :: P2 identity sweep + tenant filter audit (repository layer)
- NEXT :: P3 AI gateway + queue + Groq removal from PHI paths
- NEXT :: P4 banner on dashboard "Latest abnormal labs" + trends + Explain tab
- NEXT :: P4 voice critical-value handling in the Cloudflare worker
- NEXT :: P4 conversion provenance shown in the reports table (m7)
- NEXT :: P4 share page free-text `relatedTo` sanitisation
- NEXT :: P5 observability
- NEXT :: P6 monetisation
- NEXT :: P7 B2B + rate limits
- NEXT :: P8 interop
- NEXT :: P9 scale
- NEXT :: P10 expansion (flags)
- NEXT :: P11 compliance
- NEXT :: P12 GTM
- NEXT :: P13 final audit

## Clinical QA findings

Closed 2026-10-15 (c7b7461, d21c083, 2d495fe, 83f83af, 2f92314, 2dc9afc):

- unit-blind critical classifier (B1/B2 reproductions now pinned by tests)
- critical banner only on one surface; no packet escalation; no advisory for
  an unreadable unit
- FHIR emitted unvalidated legacy LOINC codes
- `—–—` rendered for labs with no printed range on reports + share
- dashboard home and profile lacked the information-only notice

Still open:

- `/api/v1/structure` and translate routes render no disclaimer audit trail
- share page free-text `relatedTo` is not sanitised
- banner alert semantics (m6): the SSR-rendered banner is not announced
- share banner placement (m9); duplicate 112 constant in `triage.ts` (n3)
- legacy lab rows are never re-normalized (n2)
- WhatsApp share text has no disclaimer (P10, n1)
