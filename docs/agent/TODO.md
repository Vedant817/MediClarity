# MediClarity master in-flight todo (P0..P13)

Tick only after gates green. Each commit ships its own files.

- P0 T0.10 CHECK :: docs/architecture/ROUTES.md + coverage probe :: b527de8
- P0 T0.11 CHECK :: CURRENT.md + DATA_FLOW_POLICY v0 :: b527de8
- P1 T1.1 CHECK :: eval/dataset/schema.json :: e6cafce
- P1 T1.2 CHECK :: 4 synthetic golden reports :: eval/dataset/files/
- P1 T1.3 CHECK :: eval/runner/extract-eval.mjs (`npm run eval`, 4/4 gates) ::
  20225af^
- P4 CHECK :: critical-value classifier (src/lib/critical-values.ts, 12 tests)
- P4 CHECK :: 112 in triage + voice + record-chat emergency copy
- P4 CHECK :: critical banner wired to reports page + share page (20225af)
- NEXT :: P4 LOINC curated table (CURATED_LOINC + local-code provenance)
- NEXT :: P1 T1.4 grow golden set toward 30 reports + OCR/LLM stages in runner
- NEXT :: P2 identity sweep + tenant filter audit (repository layer)
- NEXT :: P3 AI gateway + queue + Groq removal from PHI paths
- NEXT :: P4 missing-range copy ("not provided by the lab") + share `relatedTo`
- NEXT :: P5 observability
- NEXT :: P6 monetisation
- NEXT :: P7 B2B + rate limits
- NEXT :: P8 interop
- NEXT :: P9 scale
- NEXT :: P10 expansion (flags)
- NEXT :: P11 compliance
- NEXT :: P12 GTM
- NEXT :: P13 final audit

## Open clinical MAJORs (from the clinical QA pass)

- `/api/v1/structure` and translate routes render no disclaimer audit trail
- share page free-text `relatedTo` is not sanitised
- `reports/page.tsx` shows `—–—` for labs with no printed range instead of
  "not provided by the lab"
