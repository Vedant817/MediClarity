# Findings

_Verifier + critic findings live here. Severity: **BLOCKER** (must fix before the task is done), **MAJOR** (fix before phase exit), **MINOR** (fix or defer with a note), **NIT**. Status: OPEN, FIXED (commit SHA), DEFERRED (ADR link), WONTFIX (ADR link)._

| ID | Date | Source (T/P/S/audit) | Severity | Area | Finding | Evidence | Recommendation | Owner task | Status |
|---|---|---|---|---|---|---|---|---|---|
| F-P1 | 2026-10-08 | P | MINOR | agent-ledger | T0.1 ledger row still `TODO` without commit SHAs while 3db3aea/8ae08a3 had landed; breaks cold-resume (§3.2) and the §3.7 DoD | PROGRESS.md T0.1 row vs `git diff 3db3aea 8ae08a3` (empty) | Record DONE with SHAs + verifier verdict | T0.1 | FIXED (RECORD commit, phase/p0-bootstrap, 2026-10-08) |
| F-P2 | 2026-10-08 | P | MINOR | agent-ledger | Session log claimed gitleaks was not installed; `gitleaks version` = 8.30.1 (present) | SESSION_LOG.md:7 vs `gitleaks version` | Record observed tool + version + date; re-check per session | T0.1 | FIXED (same RECORD commit) |
| F-P3 | 2026-10-08 | P | MINOR | agent-ledger | `headingRe` accepted bold `T<n>.<m>` IDs outside §8 (phantom requirements); `rowRe` only matched rows whose ID was the first cell | scripts/agent/check-ledger.mjs:26-27 review | Scope heading regex to §8; parse first non-empty row cell; added regression tests | T0.1 | FIXED (same RECORD commit) |
| F-P4 | 2026-10-08 | P | NIT | docs | ADR template typo "tindings" → "findings" | docs/adr/0000-template.md:32 | One-character fix | T0.1 | FIXED (same RECORD commit) |
| F-P5 | 2026-10-08 | P | NIT | agent-ledger | Coverage baseline cited 146 (pre-T0.1) while HEAD ran 150 | PROGRESS.md:193 vs `npm test` output | Annotate both counts with dates | T0.1 | FIXED (same RECORD commit) |
| F-P6 | 2026-10-08 | P | NIT | agent-ledger | Ledger/session dates (2026-10-07) predate commits (2026-10-08 +0530) | PROGRESS.md:2, SESSION_LOG.md:5 vs `git log` | Note the session spanned the boundary | T0.1 | FIXED (same RECORD commit) |
| F-P7 | 2026-10-08 | P | MINOR | repo-hygiene | Root `.gitignore` does not yet cover `eval/private/`, `mc-wt/`, `*.safetensors`, `*.gguf` (nothing sensitive tracked today) | verifier's gitignore review vs playbook T0.8 | Extend .gitignore in T0.8 | T0.8 | OPEN |

_No findings yet. The P0 baseline audit (T0.10) populates this file, and every verifier run appends to it._
