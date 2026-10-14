# Eval (golden-set) directory

Ground truth documents for the Medilab extraction-quality harness. India-focused.
Source classification L-8 through L-11 (synthetic, USMLE/self-annotated, anonymized with
clinician approval, below-range synthetic — the rare patterns that matter.) Synthetic-only
is committed; anonymized real reports are stored out-of-tree and referenced via file URI.

PHI never lands in git: eval/private/** is gitignored.
