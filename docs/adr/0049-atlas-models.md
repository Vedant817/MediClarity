# 0049. Complete the twelve reference views

Accepted locally on 2026-12-29 for T10.12. Distribution and clinical review are open in HA-023 and HA-024.

## Context

Three choices had no local geometry. A direct stomach URL failed, and substituting nearby anatomy would mislead users. The report viewer must work without sending report terms to an asset provider.

## Decision

Use selected meshes from the pinned 2024 Z-Anatomy Blender archive. Keep the three adapted GLBs in ignored `output/atlas-review/`, licensed under CC BY-SA 4.0 and credited in the viewer and ATTRIBUTION.md. Extract only named mesh data offline, with scripts disabled. Test the local GLBs against the viewer's part names. Keep unmatched structures at overview level. The atlas has a single thyroid gland mesh and no separate maxillary sinus object. Do not manufacture lobe or cheek locations.

### Local review boundary

The owner confirmed that no sign-offs exist. Default to text for these three entries, including every public share. The server never opens or serves the private meshes. A previous design used a development GET endpoint. It could not reliably distinguish a local request behind a proxy, and a separate download bypassed report ownership. We removed that endpoint. The existing POST enables a local file picker only after opt-in, development, matching loopback host, entitlement and report ownership checks. The browser checks its own hostname and verifies the file digest before parsing in memory. The picker is limited to the active organ. POST removes pending part selections outside review. Keep the files out of public, Git, deployment uploads, Docker contexts and Next output traces. Reject old public copies during Next configuration.

## Alternatives and trade-offs

BodyParts3D alone lacks a thyroid gland in the inspected v4 listings. Procedural approximations cannot offer the same source traceability. The new files add a Blender dependency only for rebuilding assets. ShareAlike adds a distribution review, including the publisher's guidance on app code. No changes to the project's source license are authorized. Use the pinned version only, never automatically fetch a newer release.

## Drawbacks and reversal

Generic examples have limited anatomical detail. Model selection is English-only and cannot establish the location of a finding. Keep the three entries pending until cleared. Disabling local review immediately restores written guides on the next page load. The nine HRA references are independent.
