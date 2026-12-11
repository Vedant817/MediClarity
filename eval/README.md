# Eval (golden-set) directory

Ground truth documents for the Medilab extraction-quality harness. India-focused.
Source classification L-8 through L-11 (synthetic, USMLE/self-annotated, anonymized with
clinician approval, below-range synthetic — the rare patterns that matter.) Synthetic-only
is committed; anonymized real reports are stored out-of-tree and referenced via file URI.

PHI never lands in git: eval/private/** is gitignored.

## Layout

| Path                        | What it is                                                     |
| --------------------------- | -------------------------------------------------------------- |
| `dataset/schema.json`       | Shape of a golden record (T1.1).                               |
| `dataset/files/*.txt`       | The synthetic report text, one file per record.                |
| `dataset/ground-truth.json` | Hand-checked expectations for every printed row (schema v4).   |
| `runner/extract-eval.mjs`   | The runner. `npm run eval`.                                    |
| `runner/probe.mjs`          | Prints dataset inventory without scoring anything.             |
| `heldout/`                  | Held-out split (frozen, never tuned against). See its README.  |
| `private/`                  | Real or graded material. Gitignored, never referenced from CI. |

## Splits: dev (frozen) vs held-out

Audit (Goal 2/7 gap A, 2026-12-11): the headline "F1 1.0" was measured on the
7-report/55-row dev set the normalization layer was tuned against, scoring
only the deterministic layer. That proves regression-freedom on a known set,
not generalization. The dataset is therefore split:

- **`dev` (`eval/dataset/`, frozen — see `FROZEN.json`):** tuning/regression
  set. CI runs it by default (`npm run eval` = `--split dev`).
- **`heldout` (`eval/heldout/`):** never tuned against; populated by the
  200+ report suite (Goal 3/7). `--split heldout` before population exits 1
  with `NO_HELDOUT`; `--split all` scores both and reports per-split.

Held-out rules (no tuning, frozen once populated, PHI handling) live in
`eval/heldout/README.md` and are binding.

## What the runner actually runs

The runner scores the **deterministic normalization layer** (`normalizeLab`) against
ground truth, and reports the OCR and LLM stages as `not run`: those need vendor
credentials, and printing a number for a stage that did not execute would be a
fabricated score. The stage block in the JSON says which is which.

Each report file must have an entry in `ground-truth.json` keyed by its file name, and
the runner fails (`every_report_has_a_file`) if a file is added without ground truth.

## Ground-truth entry

```json
{
  "test": "Fasting Glucose",
  "value": 138,
  "unit": "mg/dL",
  "refMin": 70,
  "refMax": 110,
  "flag": "high",
  "loinc": "2345-7",
  "expect": { "value": 7.6589226, "unit": "mmol/L", "refMin": 3.8849608, "refMax": 6.1049383 }
}
```

- `test` / `value` / `unit` / `refMin` / `refMax` are the row **as printed** — the input
  the extraction stage would produce.
- `expect.*` is the expected **normalized** output: `value`, `unit`, `refMin`, `refMax`,
  `canonicalName`, `loinc`, `localCode`. Any key left out defaults to the printed row, so
  only unit conversions and wanted end states need writing.
- `flag` is always the expected flag after deterministic review of the printed interval:
  a printed flag with **no** printed interval must come out `unknown`, and a printed flag
  that contradicts a printed interval is recomputed from the interval (N2).
- `loinc` asserts the exact curated code. `localCode: true` asserts that no standard code
  is claimed and a MediClarity local code is assigned.

### Documented gaps

`gap` marks a printed name the vocabulary does not cover yet. It has to name **the wanted
end state** in `expect.*`, not today's behaviour — otherwise it is not a gap:

```json
{
  "test": "MCV",
  "value": 79.4,
  "unit": "fL",
  "refMin": 80,
  "refMax": 100,
  "flag": "low",
  "expect": { "canonicalName": "Mean Corpuscular Volume (MCV)", "loinc": "787-2" },
  "gap": "Vocabulary gap: MCV has no alias."
}
```

Gapped rows are reported in `known_gaps`, and are excluded from `coding_accuracy` so the
accuracy figure stays a real signal. A gap that starts passing is reported in `stale_gaps`
and **fails the run** (`no_stale_gaps`) — so closing a gap forces the expectation to be
tightened in the same change. Gaps can only move in the strict direction.

## Gates

`npm run eval` exits non-zero if any gate fails:

| Gate                        | Meaning                                                     |
| --------------------------- | ----------------------------------------------------------- |
| `every_report_has_a_file`   | Every ground-truth report has its file, and vice versa.     |
| `every_report_count_match`  | No row was duplicated or dropped.                           |
| `zero_dropped_labs`         | No lab went missing during normalization.                   |
| `flag_accuracy_100pct`      | Every flag matches the printed-interval rule.               |
| `canonical_coverage_100pct` | Every lab ends up with a canonical name.                    |
| `coding_accuracy_100pct`    | Code expectations met, over entries that assert today.      |
| `no_stale_gaps`             | No documented gap closed without the dataset being updated. |

`tests/eval-runner.test.mjs` runs the runner inside `npm test`, so a normalization or
coding regression fails the suite rather than sitting unread in a JSON file.
