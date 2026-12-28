# 10. Printed-name mapping engine, local-code scheme, and re-normalization policy

- Status: Accepted
- Date: 2026-10-15
- Phase/Task: T4.2

## Context

T4.1 produced the curated analyte table; T4.2 must consume it. The old normalizer matched a hand-kept 14-entry lexicon, and the codebase carried a second curated LOINC list (`CURATED_LOINC`) that had already drifted from the table (LDL was `13457-7`, the "by calculation" code, while the table holds `2089-1`, the direct-measurement row). Two mapping requirements pull in opposite directions: the table must be used as printed by real Indian labs (method suffixes, parentheticals, reversed word order, Devanagari, dipstick units), and the non-negotiables forbid fuzzy matching or any invented code. Separately, labs already stored by the old lexicon carry derived fields (canonical names, `2345-7` on fasting-glucose rows, `MC-LOCAL:` codes, `normalization.version: 2026-08-31`) that the new engine computes differently.

## Decision

**`src/lib/analyte-mapper.ts` maps a printed name in a fixed, reviewable phase order; anything the table does not carry becomes an explicit `MC-UNMAPPED-<fnv1a32>` local code, and stored labs are re-normalized by replaying their stored `original` row through the current normalizer.**

Phase order (first hit wins; none of the phases is fuzzy):

0. **Context overrides**, because a bare name can be the alias of the wrong row: a dipstick-style unit on a glucose-family or protein name (a urinalysis "Glucose 4+" must never become blood glucose by the random row's conversion), a urine section around a bare glucose name, a fasting / post-meal / random section around a bare glucose name, and an absolute-count word or `10^3/uL`-style unit on a bare differential name (the bare name is the percent row's alias).
1. **Exact alias** against the table's index (exact-match only, never fuzzy).
2. **Context rules** for qualifiers the table cannot hold per row: fasting / post-meal / random on a glucose-family name, "free" on T4/T3.
3. **Bounded transform closure** — trailing parentheticals, method qualifiers (hexokinase, HPLC, CLIA, …), haemo/hemo unification, punctuation flattening, two-word reversal — with every derivative looked up exactly, capped at 24 candidates so a pathological name fails closed.
4. **Unmapped**: `MC-UNMAPPED-<fnv1a32 of the normalized name>`, no LOINC, confidence 0, and a provenance sentence.

Standing rules:

1. **Devanagari is a curated word table**, not transliteration: a small reviewed list bridges the common printings, and a word outside it stays Devanagari, matches nothing, and fails closed.
2. **Local codes are `MC-UNMAPPED-<fnv1a32>`** — stable across case and whitespace, never LOINC-shaped, derived only from the normalized name (so they cannot carry patient data). The old `MC-LOCAL:<slug>-<fnv1a8>` scheme is retired.
3. **`CURATED_LOINC` is retired.** `src/data/analytes.v1.json` is the only source of codes; `src/lib/loinc.ts` is reduced to the handoff (`codingForMapping`) plus the FHIR exit check (`isCuratedCodeFor`), so an old code cannot be presented as a standard concept on the way out.
4. **Re-normalization replays from `original`.** `scripts/migrations/{renormalize,run-renormalize}.mjs` recompute derived fields from the stored printed row, are idempotent by `normalization.version`, dry-run by default, refuse production, and report rows that cannot be replayed instead of guessing. Derived fields are never edited directly.
5. **Review states**: `provisional_unreviewed` | `double_checked` | `clinically_reviewed`. Only the last is clinical sign-off; the table's `review.status` maps onto it, and FHIR keeps printing the courtesy note for anything less.

## Alternatives considered

1. **Fuzzy or nearest-name matching** - why not: directly contrary to the fail-closed non-negotiable; a near-miss binds a patient's row to the wrong analyte, code, and bounds at once.
2. **Propagating extraction's section headers into urine rows now** - why not yet: extraction does not carry a per-row section, so urine electrolytes (same units as serum) remain ambiguous and stay unmapped; the engine already accepts `sectionContext` and will use it once T4.4/T4.6 supply it. Documented residual, not a hidden assumption.
3. **Migrating by editing derived fields in place** - why not: it would bake the old lexicon's mistakes (wrong glucose code, legacy local codes) deeper. Replay-from-`original` is the only auditable path, and it is re-runnable when the engine changes again.
4. **A single "longest alias wins" map** - why not: precedence must be explicit and reviewable because the same printed token legitimately redirects by context ("Glucose" + `4+` is urine; "Glucose" under a fasting header is fasting); ordered phases make that auditable, a single map cannot.

## Trade-offs

- Gain: one reviewed precedence order; every code traces to a table row; the loader's reservation rules make hidden aliases impossible; re-normalization is cleaned-up replay with a dry-run report.
- Cost: conservative by design. Printed names outside the table (for example "Transferrin Saturation") stay local-coded; urine electrolytes stay ambiguous until extraction carries sections; only ANC/ALC have absolute-count rows, so other absolute differentials (eosinophils, basophils) still land on their percent rows, which is harmless while those rows carry no bounds.

## Drawbacks / risks

- `MC-UNMAPPED-` codes are 32-bit hashes: two different unknown names could collide onto one local code. The blast radius is a shared label between two uncoded analytes; a known code, a bound, or an escalation cannot be affected. Accepted and documented.
- The Devanagari word table is small; Hindi-only printouts may land in the unmapped bucket until T4.6's coverage work.
- `MC-HCO3` (bicarbonate) was added after the table's second blind pass and awaits the next one (T4.1 follow-up, recorded in the ledger); it is coded from a single verified lookup pass.
- Whole-table regeneration and the mapper's alias index share one source; adding curated rows is cheap, but every addition still needs a real printout behind it (no speculative aliases).

## Reversibility (cost to undo)

Cheap. `MAPPER_VERSION` (`curated_v1`) and `normalization.version` travel with every stored row, so a revised engine is a new version value plus a re-run of the migration CLI — the replay source (`original`) never changes. Retiring the mapper entirely would mean restoring the old lexicon-only path, which the table now supersedes.

## Follow-ups (tasks/findings created)

- T4.4/T4.6: per-row section from extraction closes the urine-electrolyte residual; table-driven critical values consume the table's bounds.
- T4.6: coverage work over the unmapped bucket (the mapper logs every `MC-UNMAPPED-` assignment to the report surfaces).
- Ledger: bicarbonate second blind pass; clinical sign-off (HA-007) now covers all 74 rows.
