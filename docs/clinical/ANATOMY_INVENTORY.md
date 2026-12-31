# Anatomy asset inventory (A02)

Generated catalog of record for shipped/local-review anatomy assets.
Machine checks: tests/anatomy-inventory.test.mjs (manifest completeness,
sha256 pins, GLB node contract, hotspot sanity). Human sign-off columns
stay empty until HA-023 (distribution terms) and HA-024 (clinical review)
close — nothing here simulates those approvals.

| Organ        | Status  | File               | License      | SHA-256 (prefix) | Parts (node contract) | Clinical sign-off |
| ------------ | ------- | ------------------ | ------------ | ---------------- | --------------------- | ----------------- |
| bladder      | local   | bladder.glb        | CC-BY 4.0    | 4bec5fdc117c…    | see test              | pending (HA-024)  |
| brain        | local   | brain.glb          | CC-BY 4.0    | 680469ddd5e1…    | see test              | pending (HA-024)  |
| heart        | local   | heart.glb          | CC-BY 4.0    | 98f66e46b149…    | see test              | pending (HA-024)  |
| intestine    | local   | intestine.glb      | CC-BY 4.0    | b3046d2af718…    | see test              | pending (HA-024)  |
| kidney       | local   | kidney.glb         | CC-BY 4.0    | 58f0227d45b1…    | see test              | pending (HA-024)  |
| liver        | local   | liver.glb          | CC-BY 4.0    | 2ab712216dc8…    | see test              | pending (HA-024)  |
| lung         | local   | lung.glb           | CC-BY 4.0    | 87034b62c3fb…    | see test              | pending (HA-024)  |
| nose-sinus   | pending | — (not in public/) | CC-BY-SA 4.0 | 1a630a97e790…    | see test              | pending (HA-024)  |
| pancreas     | local   | pancreas.glb       | CC-BY 4.0    | 553411dfc039…    | see test              | pending (HA-024)  |
| right-kidney | pending | — (not in public/) | CC-BY 4.0    | d80ee5a109a5…    | see test              | pending (HA-024)  |
| spleen       | local   | spleen.glb         | CC-BY 4.0    | 09231afe9990…    | see test              | pending (HA-024)  |
| stomach      | pending | — (not in public/) | CC-BY-SA 4.0 | 15b94dca359a…    | see test              | pending (HA-024)  |
| thyroid      | pending | — (not in public/) | CC-BY-SA 4.0 | 11db8821c081…    | see test              | pending (HA-024)  |

- Local organs ship self-contained GLBs (embedded buffers, no external images).
- Pending organs (stomach, thyroid, nose-sinus, right-kidney) exist only as
  pinned local-review files outside public/; the viewer renders the
  educational placeholder for them, never a wrong-organ mesh.
- Lung and brain are merged meshes with no part catalog (manual only).
