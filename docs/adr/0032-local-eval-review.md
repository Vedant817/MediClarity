# 0032. Local evaluation review

Accepted for synthetic use, 2026-12-26.

## Context

OCR can miss identifiers, especially handwritten names, barcodes and QR codes. Blacking out only detected names leaves missed pixels intact.

## Decision

Start with a black page. Copy only tightly bounded, reviewer-approved result lines whose text matches a known analyte and a constrained measurement format. All other regions, including overlaps, remain black. Convert age to a band only in text. Require a second inspection of the output. Generate a development-only offline HTML review file without an HTTP listener.

## Alternatives and trade-offs

A general entity recognizer retains more layout but can miss unrecognized identifiers. A hosted annotation service adds a processor. This approach drops unknown rows and can bias an evaluation toward easy layouts. Record exclusions separately and never use these images as a representative OCR benchmark.

## Drawbacks and reversal

A reviewer can approve a box with unrelated pixels. Treat all artifacts as sensitive. Remove the local tool to reverse the decision. No application data migration is involved.
