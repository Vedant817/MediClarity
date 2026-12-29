# Private review of the three anatomy models

**Pending decisions** · HA-023 covers distribution terms. HA-024 covers clinical sign-off. No approval is recorded. These files and screenshots of them must stay local. The release provides written guides for stomach, thyroid and nose/sinuses. The nine previously released references remain available.

## Open a review copy

Use a development checkout with a synthetic report and an entitled test account. Keep all patient data out of this review.

1. Run `node scripts/dev/fetch-anatomy-models.mjs` and check for three “local hash verified” messages. If missing, follow the [offline build instructions](../../ATTRIBUTION.md). Each local GLB belongs under `output/atlas-review/`, outside the public tree.
2. In a temporary PowerShell session run `$env:FEATURE_LOCAL_ATLAS_REVIEW='true'` and then `npm run dev -- --hostname 127.0.0.1 --port 3219`. Open the app on that loopback address. Do not expose the session through a tunnel.
3. Sign in as the synthetic report owner. Open the report’s Visualize tab, select the organ, and choose the corresponding local GLB. The browser verifies the SHA-256 in [the manifest](../../public/models/manifest.json) before parsing. The review copy stays in memory. Repeat on switching organs.
4. Stop that development session and close the temporary shell after review. A production build, another user's report, a public share, or a session with the flag off must never offer local review.

## Clinical decision · HA-024

Review the exact file hashes and the written guides separately. Use the [coverage matrix and anatomy references](ANATOMY_COVERAGE.md). Check both default and rotated views. Inspect context, isolation, reset, keyboard and reduced motion. Confirm the educational disclaimer, emergency wording and explanations with the responsible clinician.

| Synthetic input or action                                                                               | Expected outcome                                                          |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Flagged TSH or “left thyroid lobe”                                                                      | Whole gland and contextual cartilage. No lobe highlighted                 |
| “Parathyroid hormone” alone                                                                             | No thyroid suggestion                                                     |
| “Gastric mucosa”                                                                                        | Lining selectable. The round opening is labeled as an intentional cutaway |
| “Non-gastric mucosa” or “ectopic gastric mucosa in the duodenum”                                        | No stomach highlight                                                      |
| “Frontal sinus”                                                                                         | Gold on the frontal sinus only after opening the correct local model      |
| “No Rt. frontal sinus abnormality”, “frontal/ethmoid sinuses”, “right frontal sinus”, “maxillary sinus” | No precise selection. The maxillary sinuses are expressly excluded        |
| “Sinus rhythm”                                                                                          | No nasal suggestion                                                       |
| Select a different part manually                                                                        | Teal selection, distinct from the report cue                              |
| Select the wrong GLB, or change one byte                                                                | Refuse the file, retain the guide and allow retry                         |
| Disable WebGL or open a shared view                                                                     | Readable guidance with no unsupported location                            |

## Distribution decision · HA-023

Check the [pinned source and credits](../../ATTRIBUTION.md), the [publisher's Z-LICENSE](https://docs.google.com/document/d/1peWW_7IiVgTTAwcI_auv38YSJ6qGWRuTMxzzhkRpXIk/edit?tab=t.0) and [CC BY-SA 4.0 terms](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en). Resolve the publisher's application-code and image guidance, the archive version, attribution, adaptations and redistribution terms. Record whether the intended release is permitted, requires separate terms or requires replacement assets. No project license change or public release is authorized by this checklist.

## Local test evidence

On 29 December 2026 a synthetic React viewer run in desktop Chrome used a 390 by 900 viewport, SwiftShader and fourfold CPU throttling. It rejected a mismatched GLB before each successful open. The first visible viewer after file selection took 1,691 ms for thyroid, 1,470 ms for nose/sinuses and 1,375 ms for stomach in that single run. Timings include local file handling and two animation frames after loading. The release fixture made zero model requests for those three topics. The separate API integration test used mock authentication and an isolated database. These results do not establish clinical validity or mobile performance.

## Device evidence

Use a physical test phone with synthetic data after confirming an authorized access path. Record the model, OS, browser, resolution, power mode, WebGL availability and exact artifact hashes. Keep the review session private. Measure cold and repeat time to the first visible model, rotation responsiveness, memory pressure, view changes and recovery after backgrounding. Check touch targets and horizontal overflow. Record a separate no-WebGL result. A throttled desktop browser does not establish hardware performance.

## Decision record

For each review record the date, role, build revision, GLB hashes, pass or required corrections, and a link to the private decision record in the corresponding [human action](../agent/HUMAN_ACTIONS.md). Do not put patient screenshots, credentials or legal correspondence into Git. A new derivative requires renewed hash and content review. Approval does not automatically enable publishing.
