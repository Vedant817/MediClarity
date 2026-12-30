# 5. Explicit scanner coverage and historical credential disclosures

- Status: Accepted
- Date: 2026-10-13
- Phase/Task: T0.4

## Context

Independent rechecks of `0b1dbb3` reproduced a scanner bypass: global path allowlists exempted `.env.example` and the CI workflow. Adding `condition = "AND"` enabled detection in Git mode but directory controls still skipped those paths with gitleaks 8.30.1. Removing paths exposed 20 historical findings across four commits of `.env.example`: four private credential variables and a public Clerk publishable key. The historical example also contained a database connection string with embedded credentials. Current HEAD has empty credential slots.

The previous two ignored historical findings remain pending rotation (HA-003). The additional disclosures are queued as HA-004. No credential values, raw historical blobs, or unredacted reports are included in this decision. Rotating a credential invalidates access; it does not remove bytes from Git history.

## Decision

- Remove all global path exclusions. Keep only an anchored exact-value exclusion for the nonexistent CI Clerk publishable key.
- Run a pinned gitleaks 8.30.1 binary in CI, verifying the Linux archive SHA-256 against the official release checksum captured on 2026-10-13. Explicitly scan `--all` with redacted output; fetching full history alone does not make the action scan all commits.
- Run behavioral positive and negative controls before CI scans: both formerly excluded paths must detect a newly generated synthetic credential, including when the allowed CI dummy is in the same file.
- Keep exact commit/file/rule/line fingerprints for already disclosed history, linked to HA-003/HA-004. These are acknowledged unresolved disclosures, not evidence of rotation or security readiness. New occurrences in other commits remain detectable.
- Retain fingerprints after confirmed revocation unless an independently approved history purge removes the findings. Never rewrite history as part of this task.
- Always emit the required voice check; determine changed paths inside its job. Unknown bases run the worker gates; diff execution failures fail the check.
- T0.4 remains IN-REVIEW during code correction, then BLOCKED-HUMAN until remote green/red CI evidence, branch protection, and credential rotation are confirmed. Subsequent local implementation may proceed with tested tooling; no phase exit or DONE claim relies on the missing remote proof.

## Alternatives considered

1. Path plus regex allowlists with AND: Git controls improved, but directory controls still skipped paths on the installed binary. Value-only exceptions avoid this ambiguity.
2. Remove historical fingerprints after rotation: detection still finds revoked bytes, making the gate fail without improving credential protection.
3. Purge history immediately: changes shared history irreversibly and requires human authorization. No purge is performed.
4. Retain the gitleaks action: its event-range behavior differs from the full-history acceptance contract. An explicit binary makes the command and version reviewable.

## Trade-offs

The full-history scan costs more runner time than incremental checks. Fingerprints acknowledge old disclosures while detecting new introductions; they deliberately do not remediate historical exposure.

## Drawbacks / risks

Historical credentials may remain usable until the human revokes them. The scanner cannot prove vendor revocation or detect every credential format. CI binary updates require a reviewed version and checksum change. Remote event behavior and CodeQL permissions still require real GitHub evidence.

## Reversibility

Workflow and value-exception changes are ordinary Git changes. Fingerprints can be removed after an approved purge and a successful unsuppressed scan. Credential revocation is human-owned.

## Follow-ups

- HA-003/HA-004: revoke private credentials and record confirmation without key material.
- HA-001/HA-002: branch protection and remote green/red workflow proof.
- T0.5: staged scanner gate with redaction and explicit missing-binary warning.
- T0.8/T2.17: maintain disclosure inventory and rotation runbook.
- T9.1: measure CI duration/cache effectiveness before combining jobs.

Sources: [gitleaks configuration](https://github.com/gitleaks/gitleaks#configuration), [action implementation](https://github.com/gitleaks/gitleaks-action/blob/v2/src/gitleaks.js), [release checksums](https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_checksums.txt), accessed 2026-10-13.
