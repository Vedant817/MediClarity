# 3D Model Attribution

Educational organ visualizations in MediClarity use free-licensed 3D models.
No model depicts any individual patient; all views are illustrative.

## Human Reference Atlas 3D Reference Object Library — CC-BY 4.0

Heart, lung, kidney, liver, large intestine, pancreas, brain, urinary
bladder, and spleen meshes come from the Human Reference Atlas (HRA) 3D
Reference Object Library, sourced from the HRA CDN. The viewer loads the local copies in
`public/models/`.

- Source: https://humanatlas.io/3d-reference-library
- Per-organ files resolved via the HRA reference-organs API
  (`https://apps.humanatlas.io/api/v1/reference-organs`)
- License: Creative Commons Attribution 4.0 International (CC-BY 4.0)
- Required credit (shown in-app wherever a model is displayed):
  "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)"

## Local review only · Z-Anatomy under CC BY-SA 4.0

Stomach, thyroid and nose/sinuses are adapted from the [Z-Anatomy human atlas](https://github.com/Z-Anatomy/Models-of-human-anatomy/tree/eac6a02a7f638e651e3032cd87205a0341b5ec04) by Kousaku Okubo and Gauthier Kervyn. The three private adaptations retain [Creative Commons Attribution-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-sa/4.0/). BodyParts3D, © The Database Center for Life Science licensed under [CC Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). See the [BodyParts3D terms](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html).

MediClarity selected and recentered mesh groups, applied source geometry modifiers, changed materials and colors, renamed nodes and converted to GLB. The stomach retains the atlas cutaway. The thyroid includes nearby cartilage for orientation. The nose includes frontal, sphenoid and ethmoid structures. The atlas does not provide separate maxillary sinus meshes here.

**Before distribution** review HA-023. The publisher's [Z-LICENSE](https://docs.google.com/document/d/1peWW_7IiVgTTAwcI_auv38YSJ6qGWRuTMxzzhkRpXIk/edit?tab=t.0) includes application code guidance and distinguishes pre-2027 material from later non-commercial releases. Keep the pinned archive. No kidney or inner-ear assets from this atlas are included. No project source license change is implied.

### Rebuilding the three GLBs

Use the [pinned 2024 template archive](https://raw.githubusercontent.com/Z-Anatomy/Models-of-human-anatomy/eac6a02a7f638e651e3032cd87205a0341b5ec04/Z-Anatomy.zip) as `output/z-anatomy.zip`. The builder checks its SHA-256 and reads selected objects only. Outputs belong in the ignored `output/atlas-review/` directory. Do not copy them into public assets, Git, screenshots for publication or release packages. See [the review checklist](docs/clinical/ANATOMY_REVIEW.md). Blender is an offline build dependency. The refresh script verifies local files even with `--force`.

```powershell
uv run --no-project --python 3.11 --with bpy==4.3.0 --with 'numpy<2' python scripts/dev/build-atlas-models.py output/z-anatomy.zip
node scripts/dev/fetch-anatomy-models.mjs
node --experimental-strip-types --test tests/anatomy-assets.test.mjs tests/visualize.test.mjs
```

## License rules for contributors

- Never ship Sketchfab or other non-commercial (NC) models.
- Every registry entry in `src/lib/anatomy/registry.ts` must carry
  `license` + `attribution`; `node scripts/dev/fetch-anatomy-models.mjs`
  must report an organ as `local` before release. The private review files stay `pending` even after verification.
