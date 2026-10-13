# Pull request

<!--
  MediClarity is health-information software. It explains lab documents and
  tracks values over time. It does not diagnose, prescribe, dose, or triage.
  The checklist below mirrors the Non-Negotiables in
  MEDICLARITY_BUILD_PLAYBOOK.md §1 and is not optional: a PR cannot be merged
  with an unchecked safety box.
-->

## What changed

<!-- One or two sentences. What problem does this solve, for whom? -->

## Task

<!-- Playbook task id, e.g. T3.4. Say "none (drive-by)" if this is not planned work. -->

## Commit

<!--
  ADR-0001 requires the commit message to carry `Refs: T<n>.<m>`. Copy the line
  below into your commit body unchanged, or drop it if this is not planned work.
-->

Refs: T<n>.<m>

## Safety checklist (must all be true)

- [ ] **N1 Non-diagnostic.** Nothing here diagnoses, prescribes, doses, triages to a disease, or tells a patient "you have X". New copy is informational and points to a clinician.
- [ ] **N2 No invented reference ranges.** Any reference range shown comes from the source document. Anything else is `unknown` / "not provided by the lab".
- [ ] **N3 Fail-closed LOINC.** Any `loinc` code used is in the curated table. Unknown analytes get a local code plus provenance; nothing is guessed, and no LLM output is used as a code source.
- [ ] **N4 Disclaimers.** Every patient-facing AI surface touched here (summary, chat, voice, share page, doctor packet, WhatsApp, email, PDF, API docs) still carries the information-only disclaimer.
- [ ] **N5 No PHI or secrets.** No `.env`, `.dev.vars`, `sample-reports/*.pdf`, OCR dumps, real fixtures, tokens, or patient data in the diff, in logs, in traces, in analytics, in error reports, or in LLM-observability payloads.
- [ ] **N6 Identity from the server.** `userId`, `orgId`, and `role` are derived server-side. Nothing is trusted from a request body, query string, or header.
- [ ] **N7 Allowed processors.** Any processor that receives PHI is on `PHI_ALLOWED_PROVIDERS` (`src/lib/env.ts`), which the production boot gate enforces. `docs/security/DATA_FLOW_POLICY.md` (planned, T0.11) is the written policy. Transitional processors (Groq, Workers AI, Mistral, Cloudinary) are marked as such.
- [ ] **N8 Green gates.** `npm run lint && npm run typecheck && npm test` pass locally, plus `npm run build` when routes, pages, or config change, plus `npm run voice:test && npm run voice:typecheck` when `cloudflare/voice-agent/**` changes. No test is skipped or disabled without an ADR saying why.
- [ ] **N9 Honest claims.** No fabricated metric, customer, testimonial, accuracy number, certification, or traction anywhere, including docs and marketing copy.
- [ ] **N10 No unapproved external effects.** No real payments, messages, or production deploys processing real PHI, and no legal or compliance claim (for example "HIPAA compliant" or "DPDP certified"). Anything that needs the human is queued in `docs/agent/HUMAN_ACTIONS.md`.
- [ ] **N11 Emergency-safe copy.** Critical values and red-flag symptoms produce conservative "contact your doctor / emergency services (112 in India)" copy, never reassurance.

## Verification

- [ ] Verifier verdicts recorded in `docs/agent/FINDINGS.md` for this change (Technical, Product/Clinical, System-Design Critic).
- [ ] Every finding is either fixed here or deferred with a reason.
- [ ] Tests added or updated for the behaviour that changed; a bug fix includes a test that fails without it.
- [ ] Any new dependency is justified, exact-pinned if security-sensitive, and `npm run deps:check` passes.
- [ ] Any decision worth remembering is recorded as an ADR in `docs/adr/`.

## Notes for the reviewer

<!-- Anything non-obvious: a trade-off, a risk, a follow-up task. -->
