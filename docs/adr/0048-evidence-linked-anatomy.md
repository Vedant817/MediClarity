# 0048. Evidence-linked anatomy

- Status: Accepted locally
- Date: 2026-12-29
- Phase/Task: T10.12 follow-up, F-SU-64

## Context

The previous viewer placed a right-lobe marker for “left lobe of liver”. Broad organ words, old cached suggestions and generated text could all supply a location. A point on a generic model also suggested greater precision than the source supported.

## Decision

Keep the existing paid report tab and public share surface. Compute topics locally on each request. Ignore historical suggestions, use current structured flags, and never ask a model to supply anatomy. The owner may see one explicitly named structure per organ from source OCR. Disable automatic selection with `FEATURE_ANATOMY_GUIDANCE=false`. Automatic selection was kept off until all three local verifier reviews passed. It now defaults on for owners. Shared pages only use already shared terms and labs, always at organ level. Never display private OCR snippets on a share.

Use a single WebGL canvas, the existing local Human Reference Atlas assets and an allowlist of named meshes. Show the selected structure in context, in isolation, or switch to the complete reference. A color change describes selection only. User exploration remains available independently of the report. No clinical inference, new vendor, storage field, third-party asset request or patient analytics event is introduced.

## Alternatives considered

1. Reposition the old pins. A surface coordinate cannot reliably identify an internal structure.
2. Ask a model to validate the first model’s output. This adds inference cost and still permits unsupported anatomy or copied patient identifiers.
3. Preserve the old cache. A correction could leave the viewer displaying obsolete cues.

## Trade-offs

Conservative English phrase matching misses abbreviations and some valid mentions. Multiple distinct matches on one organ suppress automatic highlighting. Oversized text (over 100,000 characters) falls back to structured labs. The cap avoids selecting a side from a partial document.

## Drawbacks / risks

OCR errors and ambiguous wording can still affect matches. The reference illustrates a named part, never a patient's finding. Lung and brain meshes are merged. Only the left kidney and large intestine are represented. Thyroid, nose/sinuses and stomach remain text guides.

## Reversibility

Turn off automatic selection without changing stored data. Existing legacy entries can remain unread until the regular erasure process. The reference model and manual controls remain available.

## Follow-ups

Validate new assets against the node contract before replacing them. Full T10.12 expansion, including additional licensed models, sourced educational content and Lighthouse budgets, remains separate from this repair.
