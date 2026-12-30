# Expanding the educational anatomy viewer

Local inventory, 29 December 2026. The recommendations below prioritize missing views, explicit wording and mobile download size. They do not estimate how often a condition occurs. No patient records were used.

## Current coverage

Nine release models have 30 selectable structures. Three additional models bring the [private review](ANATOMY_REVIEW.md) to 12 models and 42 selectable structures. The corresponding production entries and all shared views for those three use written guides. The optimized brain and lung views currently show whole organs. A selection identifies reference anatomy only. Lab-only suggestions and shares stay at overview level. The matcher suppresses known conflicts. OCR errors, unfamiliar abbreviations and unsupported languages can still cause mistakes.

| New view                                                                                              | What you can explore                                                                                             | What a local review report can select                                                                                                              |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Stomach](https://www.cancer.gov/publications/dictionaries/cancer-terms/def/stomach)                  | Outer surface and lining, with an intentional round cutaway                                                      | Explicit stomach lining or gastric mucosa. No inferred antrum, ulcer site or fundus                                                                |
| [Thyroid](https://www.cancer.gov/publications/dictionaries/cancer-terms/def/thyroid-gland)            | Gland, thyroid cartilage and cricoid cartilage                                                                   | Overview only. The gland is one mesh. A TSH flag cannot select a lobe                                                                              |
| [Nose and sinuses](https://www.cancer.gov/publications/dictionaries/cancer-terms/def/paranasal-sinus) | Frontal and sphenoid sinuses, ethmoid air cells, nasal lining, septal cartilage, nasal bones and outer cartilage | Unsided, explicitly named sinus groups, nasal lining or septal cartilage. The maxillary sinuses are absent. No location for a side-specific phrase |

## Recommended order

1. **Right kidney and urinary tract.** Use the actual right kidney with its own cortex, capsule and hilum. Pair it with the left model in a side switcher. Test right, left, both, unknown and conflicting sides. Keep unsided lab cues neutral. Add ureters and renal pelvis next. The ureter files already include calyces and pelvis nodes, so prevent double rendering. Status (30 December 2026): the HRA right-kidney file (`kidney-female-right` v1.3, CC BY 4.0) is held locally only in gitignored `output/atlas-review/right-kidney.glb`, SHA-256 pinned in `tests/anatomy-assets.test.mjs`, with verified cortex, capsule and hilum nodes catalogued in `parts.ts`. It is now wired as a pickable local organ (`right-kidney`, pending like stomach): right-sided part suggestions resolve to it, left-sided to the left kidney model, both/unknown/conflicting sides stay at overview with no subregion, and the left model is never shown for a right finding.
2. **Small bowel and upper digestion.** The small intestine asset has separate duodenal sections and terminal ileum. Verify the source spelling `VH_F_jejenum` before binding a label. Keep the existing colon view distinct. Source the esophagus, gallbladder and appendix separately. Keep gallbladder and urinary bladder terms separate.
3. **Airways and lung segments.** Start with the trachea, carina and two main bronchi. Rebuild the lung from the unmerged original with stable segment names. Verify lobe groupings before enabling automatic selection. Keep cardiac and venous sinus words out of the nasal view.
4. **Musculoskeletal views.** Begin with the two small knee assets. Each includes a patella, femur, tibia, fibula, cartilage and meniscus. Add a skeleton locator for spine, shoulder, hip and ankle. A vitamin D result can offer educational bone context only. Never color a specific bone from it.
5. **Pelvic anatomy.** Offer uterus, ovaries, tubes and prostate by explicit term or manual selection. Keep laterality independent of a user's profile. Validate the two small single-node ovary files visually before changing the existing file size guard.
6. **Head, neck and nervous system.** Prioritize missing maxillary sinuses and separate thyroid lobes once a segmented source is available. Then add larynx, tonsils, eyes, spinal cord, disks and named brain structures. Distinguish vertebral levels from cord segments, and cerebral from cardiac ventricles.
7. **Additional systems.** A generic lymph node, thymus, sternum, pelvis and oral anatomy can be explored without implying a patient's exact location. Consider a separate manual vascular explorer after profiling the source model.

## Viewer features worth prototyping

- A body locator with front and back views, explicit patient left and right, a keyboard list and a text alternative. Only load the chosen model.
- A user-controlled section plane and labeled layers for nested anatomy. Make every cutaway visibly intentional. Provide reset and reduced-motion behavior.
- A phrase list for multi-part reports. Let readers pick each explicit structure independently instead of silently picking one when several match.
- A side-by-side comparison of two reference structures, with a common scale only when spatial registration is verified. Keep report history in a separate dated value chart.
- A lightweight 2D fallback with the same supported parts and source labels for devices without WebGL. Verify derivative image rights first.

## Source checks

The [Human Reference Atlas catalogue](https://apps.humanatlas.io/api/v1/reference-organs) returned 81 records. I inspected the GLB v2 headers and JSON chunks of 37 files, including the original versions of the nine HRA references already used. Below are 28 additional files and two higher-detail originals. Left and right files count separately. Bytes come from the GLB header. A mesh node can be an anatomical landmark or a fragment. Counts do not imply independently verified structures. These candidates have not been installed or visually validated.

| HRA asset                                                                                                                                           | Version | Original bytes | Mesh nodes |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------: | ---------: |
| [brain](https://cdn.humanatlas.io/digital-objects/ref-organ/brain-female/v1.4/assets/3d-allen-f-brain.glb)                                          | v1.4    |     11,983,380 |        283 |
| [eye left](https://cdn.humanatlas.io/digital-objects/ref-organ/eye-female-left/v1.3/assets/3d-vh-f-eye-l.glb)                                       | v1.3    |     27,462,656 |         23 |
| [eye right](https://cdn.humanatlas.io/digital-objects/ref-organ/eye-female-right/v1.3/assets/3d-vh-f-eye-r.glb)                                     | v1.3    |     20,697,640 |         23 |
| [fallopian tube left](https://cdn.humanatlas.io/digital-objects/ref-organ/fallopian-tube-female-left/v1.2/assets/3d-vh-f-fallopian-tube-l.glb)      | v1.2    |        336,732 |          4 |
| [fallopian tube right](https://cdn.humanatlas.io/digital-objects/ref-organ/fallopian-tube-female-right/v1.2/assets/3d-vh-f-fallopian-tube-r.glb)    | v1.2    |        327,504 |          4 |
| [intervertebral disk](https://cdn.humanatlas.io/digital-objects/ref-organ/intervertebral-disk-female/v1.0/assets/3d-vh-f-intervertebral-disk.glb)   | v1.0    |     48,436,136 |         48 |
| [kidney right](https://cdn.humanatlas.io/digital-objects/ref-organ/kidney-female-right/v1.3/assets/3d-vh-f-kidney-r.glb)                            | v1.3    |      1,383,740 |         24 |
| [knee left](https://cdn.humanatlas.io/digital-objects/ref-organ/knee-female-left/v1.3/assets/3d-vh-f-knee-l.glb)                                    | v1.3    |        348,328 |         20 |
| [knee right](https://cdn.humanatlas.io/digital-objects/ref-organ/knee-female-right/v1.3/assets/3d-vh-f-knee-r.glb)                                  | v1.3    |        348,376 |         20 |
| [larynx](https://cdn.humanatlas.io/digital-objects/ref-organ/larynx-female/v1.1/assets/3d-vh-f-larynx.glb)                                          | v1.1    |        463,320 |          7 |
| [lung](https://cdn.humanatlas.io/digital-objects/ref-organ/lung-female/v1.4/assets/3d-vh-f-lung.glb)                                                | v1.4    |     23,255,188 |         56 |
| [lymph node](https://cdn.humanatlas.io/digital-objects/ref-organ/lymph-node-female/v1.4/assets/3d-nih-f-lymph-node.glb)                             | v1.4    |      4,542,968 |          7 |
| [main bronchus](https://cdn.humanatlas.io/digital-objects/ref-organ/main-bronchus-female/v1.1/assets/3d-vh-f-main-bronchus.glb)                     | v1.1    |      2,858,852 |          4 |
| [mouth](https://cdn.humanatlas.io/digital-objects/ref-organ/mouth-female/v1.0/assets/3d-vh-f-mouth.glb)                                             | v1.0    |    103,690,760 |         21 |
| [ovary left](https://cdn.humanatlas.io/digital-objects/ref-organ/ovary-female-left/v1.3/assets/3d-vh-f-ovary-l.glb)                                 | v1.3    |          9,000 |          1 |
| [ovary right](https://cdn.humanatlas.io/digital-objects/ref-organ/ovary-female-right/v1.3/assets/3d-vh-f-ovary-r.glb)                               | v1.3    |          8,756 |          1 |
| [palatine tonsil left](https://cdn.humanatlas.io/digital-objects/ref-organ/palatine-tonsil-female-left/v1.2/assets/3d-vh-f-palatine-tonsil-l.glb)   | v1.2    |        930,340 |          1 |
| [palatine tonsil right](https://cdn.humanatlas.io/digital-objects/ref-organ/palatine-tonsil-female-right/v1.2/assets/3d-vh-f-palatine-tonsil-r.glb) | v1.2    |        663,256 |          1 |
| [pelvis](https://cdn.humanatlas.io/digital-objects/ref-organ/pelvis-female/v1.3/assets/3d-vh-f-pelvis.glb)                                          | v1.3    |      1,593,612 |         14 |
| [prostate](https://cdn.humanatlas.io/digital-objects/ref-organ/prostate-male/v1.2/assets/3d-vh-m-prostate.glb)                                      | v1.2    |      4,086,520 |         18 |
| [renal pelvis left](https://cdn.humanatlas.io/digital-objects/ref-organ/renal-pelvis-female-left/v1.0/assets/3d-vh-f-renal-pelvis-l.glb)            | v1.0    |         61,080 |          1 |
| [renal pelvis right](https://cdn.humanatlas.io/digital-objects/ref-organ/renal-pelvis-female-right/v1.0/assets/3d-vh-f-renal-pelvis-r.glb)          | v1.0    |         57,612 |          1 |
| [small intestine](https://cdn.humanatlas.io/digital-objects/ref-organ/small-intestine-female/v1.2/assets/3d-vh-f-small-intestine.glb)               | v1.2    |        856,536 |          9 |
| [spinal cord](https://cdn.humanatlas.io/digital-objects/ref-organ/spinal-cord-female/v1.1/assets/3d-vh-f-spinal-cord.glb)                           | v1.1    |      7,657,228 |         29 |
| [sternum](https://cdn.humanatlas.io/digital-objects/ref-organ/sternum-female/v1.0/assets/3d-vh-f-sternum.glb)                                       | v1.0    |        223,388 |          1 |
| [thymus](https://cdn.humanatlas.io/digital-objects/ref-organ/thymus-female/v1.3/assets/3d-vh-f-thymus.glb)                                          | v1.3    |         71,968 |          2 |
| [trachea](https://cdn.humanatlas.io/digital-objects/ref-organ/trachea-female/v1.1/assets/3d-vh-f-trachea.glb)                                       | v1.1    |        729,604 |          3 |
| [ureter left](https://cdn.humanatlas.io/digital-objects/ref-organ/ureter-female-left/v1.2/assets/3d-vh-f-ureter-l.glb)                              | v1.2    |        682,688 |         16 |
| [ureter right](https://cdn.humanatlas.io/digital-objects/ref-organ/ureter-female-right/v1.2/assets/3d-vh-f-ureter-r.glb)                            | v1.2    |        611,468 |         15 |
| [uterus](https://cdn.humanatlas.io/digital-objects/ref-organ/uterus-female/v1.2/assets/3d-vh-f-uterus.glb)                                          | v1.2    |        980,408 |         11 |

The [HRA reference library](https://humanatlas.io/3d-reference-library) is the source for the existing CC BY 4.0 files. Check individual object attribution and version before importing any candidate.

The [BodyParts3D v4 PART-OF list](https://dbarchive.biosciencedbc.jp/data/bodyparts3d/LATEST/partof_parts_list_e.txt) also contains esophagus (FMA7131), gallbladder (FMA7202), appendix (FMA14542), pituitary (FMA13889), adrenal glands (FMA15629, FMA15630), sacrum (FMA16202), mandible (FMA52748) and both femurs (FMA24474, FMA24475). These are atlas identifiers only. This was a catalogue check, without mesh validation. See [download and inclusion tables](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html) and [CC BY 4.0 terms](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html).

## Before adding a view

Record provenance, license and version. Verify labels against a reference and inspect all rotations. Retain stable mesh names after optimization. Exercise affirmative, negative, historical, ambiguous, wrong-side, multi-organ and shared cases. Confirm keyboard controls, narrow layouts, loading errors and WebGL loss. Profile the final download and GPU memory on target devices before setting a mobile budget. Keep all asset requests local and independent of patient identifiers.
