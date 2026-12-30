# ADR-0017: Defer RCV trend significance until a real analytical CV exists

- Status: Accepted (deferral)
- Date: 2026-12-11
- Phase/Task: P4/T6.3 trends (Goal 2/7 gap G conversion)

## Context

Reference Change Value (RCV = √2 · Z · √(CVa² + CVi²), Fraser & Harris) would
let trends say whether a change exceeds biological + analytical variation.
CVi (within-subject biological variation) is published per analyte
(EFLM/Westgard). CVa is the measuring laboratory's own analytical
imprecision for that assay — it is not in the patient's report, not in any
public table for that lab, and not derivable from MediClarity's data.

## Decision

Do not implement RCV-based significance flags. Trends remain descriptive
(values, deltas, printed ranges) with no significance claim. This is a
formal deferral under Goal 2/7 gap G, not a silent pending row.

Revisit when any of these becomes true: (a) Indian lab reports in the
sample corpus start printing measurement uncertainty/CV, (b) a partner lab
supplies assay CVa under agreement, or (c) a regulatorily accepted default
CVa source for Indian labs is published. Until then, assuming a CVa
(defaulting to a textbook value) would invent a clinical number, violating
the no-invented-numbers rule that RCV exists to serve.

## Alternatives considered

1. Ship RCV with a published typical CVa — why not: the number would look
   authoritative while being fabricated for the patient's actual lab.
2. Ship RCV with CVa=0 (biological variation only) — why not: understates
   total variation, overstates significance; same honesty problem.
3. Drop the research row entirely — why not: the deferral and its trigger
   conditions are exactly what a future contributor needs.

## Trade-offs

Trends stay descriptive (delta + printed-range context), which is safe and
honest, at the cost of the one statistically-principled significance flag
the research identified.

## Reversibility

Fully reversible: implementing RCV later is additive (per-lab CVa keyed by
source lab + assay), no migration of existing trend data required.

## Follow-ups

- Revisit on any trigger above; capture CVa in the 200+ report corpus
  (Goal 3/7) if labs print uncertainty.
