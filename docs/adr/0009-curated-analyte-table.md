# 9. Curated analyte table: location, LOINC verification, and critical-bound policy

- Status: Accepted
- Date: 2026-10-15
- Phase/Task: T4.1

## Context

P4 requires a curated analyte table of at least 60 analytes with three properties the exit criteria name directly: every LOINC code comes from a curated, reviewed table (never invented), every critical bound cites a source (never invented), and mapping is fail-closed (an unknown printed name gets a local code plus provenance, never a nearby guess).

Today the curated vocabulary is split: 11 rows of LOINC in `src/lib/loinc.ts`, alias and canonical names in `src/lib/labs.ts`, and classifier thresholds in `src/lib/critical-values.ts`. The playbook's target architecture (§5.2) places the table in the core package once P3 creates the workspace, which does not exist yet. The NLM Clinical Table Search Service (`clinicaltables.nlm.nih.gov/api/loinc_items/v3/search`) exposes `LONG_COMMON_NAME, SHORTNAME, COMPONENT, PROPERTY` for both free-text terms and exact code lookup, which makes an auditable two-way lookup possible without shipping the LOINC release files.

## Decision

**The curated table is `src/data/analytes.v1.json` (schemaVersion 1, 74 analytes), validated at module load by `src/lib/analyte-table.ts`. It relocates, mechanically and without a schema change, to the core package when P3 creates it.**

Specific rules, all enforced by the loader or the build tooling:

1. **Codes are looked up, then re-derived.** `scripts/agent/loinc-lookup.mjs` queries the NLM service per analyte and rejects candidates whose long name does not contain the expected fragment, and rejects any candidate whose long name starts with "Deprecated". `review.status` in the file records the verification state. The current table is `double_checked`: a second pass that saw only analyte labels, specimen, and method notes — not the first pass's picks — re-derived all 73 codes independently; the outcomes (agreement, the magnesium correction, and the two documented unit-variant choices for free T4/T3) are recorded in the file's `review.secondPass`. (The bicarbonate row was added after that pass and awaits the next one; see ADR-0010.) It is not `clinically_reviewed`; sign-off remains human (see HA-007).
2. **A critical bound exists only with a citation.** A row may carry `criticalLow`/`criticalHigh` only if it also carries `criticalUnit`, a `criticalBasis` string, and `sourceRefs` that resolve to an https URL with a retrieval date. A bound that loses any of these is a load-time `AnalyteTableError`, not a warning. Where cited lists disagree, the conservative end is chosen and `criticalBasis` names each cited value so a reviewer can see the choice. Where no cited list publishes an adult bound (creatinine, total bilirubin, troponin I, free T4, PT seconds), the table records `null` and says why rather than borrowing a number.
3. **Bounds are adult, age-unspecified values.** Age-banded (pediatric/neonatal) bounds are explicitly a schema v2 item; the file says so.
4. **Aliases are unique, normalized, and exact-matched.** Names normalize the same way the mapper's input normalizes (lowercase, dots/underscores to spaces, collapsed whitespace). Lookup is exact-match only — there is deliberately no fuzzy matching, because a near-miss would map a patient's test onto the wrong analyte.
5. **`conversions[]` ships empty in v1.** The field exists so T4.4 can add sourced unit factors without a schema change; until then bounds are stated in `criticalUnit`, the unit the cited list used (which is also what Indian labs print).
6. **This table is data, not advice.** It codes and compares; it never diagnoses, and no consumer may present a bound as a diagnosis.

## Alternatives considered

1. **A TypeScript data module instead of JSON** - why not: the artifact is curated data reviewed in diffs; JSON keeps it directly inspectable and lets T4.4's pipeline target a data file. The one real question was module loading, and `import ... with { type: "json" }` is verified in both transports this repo runs: Node's strip-types test loader and the Next production build.
2. **Generate codes from the LOINC release files** - why not: hundreds of megabytes of CSV plus a build pipeline, for 73 rows. The search service plus two independent passes is proportionate and records per-row provenance; revisit if the table grows by an order of magnitude.
3. **Fuzzy name matching to raise mapping coverage** - why not: directly contrary to the fail-closed non-negotiable. Unknown names stay unknown and get `MC-UNMAPPED-<fnv1a32>` plus provenance (the scheme T4.2 implements; see ADR-0010).
4. **Create the `packages/` workspace now and put the table there** - why not: the workspace, build graph, and import story are P3's ADR; forking that migration early would create a second, conflicting layout.

## Trade-offs

- Gain: one reviewed artifact with per-row provenance; regeneration is reproducible (`loinc-lookup.mjs` then `build-analyte-table.mjs`, output formatted through the repo's prettier config); safety-critical rows are pinned by tests, so a regeneration cannot silently re-point an escalation.
- Cost: 19 of 74 rows carry bounds, and only where US call-back lists publish them; five analytes that clinicians would want bounded (creatinine, bilirubin, troponin, FT4, PT) are explicitly `null` with a recorded reason. That is the honest state, not a finished one.
- Cost: regeneration needs network access to the NLM service; the committed JSON is the canonical artifact and the scripts are reviewed tooling, not a CI step.

## Drawbacks / risks

- The cited lists are US labs; Indian call-back conventions may differ. Bounds could over-escalate (the conservative direction was chosen deliberately) or, in a few rows, under-match local practice. The banner copy stays information-only ("contact your doctor", emergency services 112) so over-firing costs attention, not safety.
- `double_checked` is a data-verification state, not clinical sign-off. Until a clinician reviews the table (extends HA-007), it must not be described as clinically reviewed anywhere.
- The NLM service can rename concepts (it did: RDW is now "Erythrocyte [DistWidth]…"). Renames fail loudly because fragments stop matching; that is the intended failure mode.
- Bounds are stated in report units only until T4.4 lands sourced conversions; a document in mmol/L for a mg/dL-bounded analyte relies on the classifier's existing conversion table in the meantime.

## Reversibility (cost to undo)

Cheap. T4.2's `normalizeLab` is its first runtime consumer, through `analyte-mapper.ts`. A schema change is a versioned file (`analytes.v2.json`) plus a loader update. The relocation to `packages/core/analytes/` at P3 is a path change in one import.

## Follow-ups (tasks/findings created)

- T4.2 (done): the fail-closed mapping engine consumes `findAnalyteByName()` alias-first with ordered context overrides, `MC-UNMAPPED-` local codes, and replay-from-`original` re-normalization — see ADR-0010.
- T4.4: sourced unit conversions (factors with citations), which also unlocks the Mayo FT4 bound (7.8 ng/dL) recorded in the row's note.
- T4.6: table-driven critical values; the classifier must consume table bounds where cited and keep a documented fallback list (creatinine, bilirubin) until sources land.
- HA-007 extension: clinical review of the table's rows, not only the original 11 LOINC rows.
- Schema v2 candidates: age-banded bounds; qualitative/flag-driven escalation (troponin, urine dipstick) that numeric bounds cannot express.
