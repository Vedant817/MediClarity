# Held-out eval split (not yet populated)

This directory is the **held-out** half of the golden-set eval (Goal 2/7 gap A,
populated by the 200+ report suite in Goal 3/7). It exists so the dev set in
`eval/dataset/` can stop being both the tuning set and the reported score.

## Rules (binding)

1. **Never tune against held-out.** No prompt, alias, threshold, or code change
   may be justified by held-out failures beyond reporting the aggregate score.
   If a held-out failure class must be fixed, reproduce it synthetically in
   the dev split first, fix there, then re-measure held-out untouched.
2. **Frozen once populated.** Reports added here are immutable expectations;
   corrections require a new file name, never an in-place edit of ground truth.
3. **Layout mirrors dev:** `ground-truth.json` (same schema, see
   `eval/dataset/schema.json`) + `files/*.txt`, one file per report id.
4. **Real patient material never lands in git.** Synthetic held-out reports
   may be committed here; consented/de-identified real reports stay in
   `eval/private/` (gitignored) and are referenced by file URI only.
5. **CI runs dev by default** (`npm run eval`). Held-out is run explicitly:
   `node eval/runner/extract-eval.mjs --split heldout` or `--split all`.
   Requesting `heldout` before population exits 1 with verdict `NO_HELDOUT` —
   loud, never a silent fallback to dev.
