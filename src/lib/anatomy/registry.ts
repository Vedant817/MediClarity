import type { OrganId, OrganModelEntry } from "./types.ts";

/** The viewer loads local references only. See ATTRIBUTION.md for source versions.
 * Legacy coordinates are not used for highlights. See parts.ts for the mesh contract.
 */
const HRA = "https://cdn.humanatlas.io/digital-objects/ref-organ";
const LOCAL = "/models";

function hra(path: string): string {
  return `${HRA}/${path}`;
}

function entry(
  organId: OrganId,
  glb: string,
  localFile: string,
  license: string,
  attribution: string,
  hotspots: OrganModelEntry["hotspots"],
  conditions: string[],
  camera?: OrganModelEntry["camera"],
  meshStatus: OrganModelEntry["meshStatus"] = "local",
): OrganModelEntry {
  return {
    organId,
    glb,
    fallbackGlb: `${LOCAL}/${localFile}`,
    license,
    attribution,
    meshStatus,
    camera: camera ?? { position: [0, 0.4, 3.2], fov: 42 },
    hotspots,
    conditions,
  };
}

const HRA_LICENSE = "CC-BY 4.0";
const HRA_ATTRIBUTION = "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)";
const ATLAS_ATTRIBUTION =
  "Z-Anatomy (Kousaku Okubo, Gauthier Kervyn), based on BodyParts3D © The Database Center for Life Science";
export const ATLAS_SOURCE =
  "https://github.com/Z-Anatomy/Models-of-human-anatomy/tree/eac6a02a7f638e651e3032cd87205a0341b5ec04";

export const MODEL_REGISTRY: Record<OrganId, OrganModelEntry> = {
  heart: entry(
    "heart",
    hra("heart-female/v1.3/assets/3d-vh-f-heart.glb"),
    "heart.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      ventricle: { label: "Ventricle", position: [0.02, 0.41, 0.0] },
      artery: { label: "Artery", position: [0.05, 0.49, 0.01] },
      circulation: { label: "Circulation", position: [0.04, 0.46, 0.01] },
    },
    ["heart health", "blood pressure", "circulation health"],
  ),
  lung: entry(
    "lung",
    hra("lung-female/v1.4/assets/3d-vh-f-lung.glb"),
    "lung.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      "lower-lobe": { label: "Lower lobe", position: [-0.07, 0.4, 0.01] },
      bronchi: { label: "Bronchi", position: [-0.01, 0.53, 0.01] },
    },
    ["lung health", "lung infection pattern", "breathing health", "cough"],
  ),
  kidney: entry(
    "kidney",
    hra("kidney-female-left/v1.3/assets/3d-vh-f-kidney-l.glb"),
    "kidney.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      cortex: { label: "Cortex", position: [0.08, 0.28, -0.08] },
      nephron: { label: "Nephron region", position: [0.08, 0.24, -0.05] },
      pelvis: { label: "Renal pelvis", position: [0.08, 0.19, -0.05] },
    },
    ["kidney health", "kidney function"],
    { position: [0, 0.4, 2.9], fov: 42 },
  ),
  // Right kidney is a separate pickable organ (not a side switch on "kidney"
  // and not unioned into the left catalog): AnatomyStage.prepare() validates
  // partsFor(organId) against the one loaded scene, so each side needs its
  // own entry/file/catalog. Local-only pending model like stomach: the GLB
  // stays in gitignored output/atlas-review/right-kidney.glb (HRA
  // kidney-female-right v1.3, CC-BY 4.0, SHA-256 pinned in
  // tests/anatomy-assets.test.mjs and the manifest) — never public/.
  // Hotspot pins are the accessor-bounds centres of the cortex/capsule/hilum
  // nodes in that file (no node transforms); the camera reuses the left
  // kidney framing because AnatomyStage auto-fits distance from the loaded
  // scene box and the right file's accessor union is the same scale
  // (0.073 x 0.098 x 0.070 vs left 0.073 x 0.125 x 0.078).
  "right-kidney": entry(
    "right-kidney",
    `${LOCAL}/right-kidney.glb`,
    "right-kidney.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      cortex: { label: "Cortex", position: [-0.072, 0.248, -0.1] },
      capsule: { label: "Capsule", position: [-0.072, 0.248, -0.1] },
      hilum: { label: "Hilum", position: [-0.064, 0.249, -0.09] },
    },
    ["kidney health", "kidney function"],
    { position: [0, 0.4, 2.9], fov: 42 },
    "pending",
  ),
  liver: entry(
    "liver",
    hra("liver-female/v1.2/assets/3d-vh-f-liver.glb"),
    "liver.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      "right-lobe": { label: "Right lobe", position: [0.06, 0.35, 0.0] },
    },
    ["liver health"],
    { position: [0, 0.4, 2.8], fov: 42 },
  ),
  stomach: entry(
    "stomach",
    `${LOCAL}/stomach.glb`,
    "stomach.glb",
    "CC-BY-SA 4.0",
    ATLAS_ATTRIBUTION,
    {
      antrum: { label: "Antrum", position: [0.3, -0.4, 0.2] },
      lining: { label: "Lining", position: [0, 0, 0.4] },
      fundus: { label: "Fundus", position: [-0.3, 0.4, 0] },
    },
    ["stomach-lining health", "acid reflux", "stomach health"],
    { position: [0.7, 0.3, 3], fov: 42 },
    "pending",
  ),
  intestine: entry(
    "intestine",
    hra("large-intestine-female/v1.3/assets/3d-sbu-f-large-intestine.glb"),
    "intestine.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    // NOTE: mesh covers the large intestine only; small-bowel illustration
    // needs a dedicated asset (tracked for a later task).
    {
      "large-intestine": { label: "Large intestine", position: [0.07, 0.13, 0.06] },
    },
    ["intestinal health", "colon health"],
    { position: [0, 0.35, 2.8], fov: 42 },
  ),
  pancreas: entry(
    "pancreas",
    hra("pancreas-female/v1.3/assets/3d-vh-f-pancreas.glb"),
    "pancreas.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      body: { label: "Body", position: [0.03, 0.27, -0.02] },
      islets: { label: "Islet region", position: [-0.02, 0.27, -0.03] },
    },
    ["blood sugar", "pancreas health"],
    { position: [0, 0.45, 2.7], fov: 42 },
  ),
  brain: entry(
    "brain",
    hra("brain-female/v1.4/assets/3d-allen-f-brain.glb"),
    "brain.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      cortex: { label: "Cortex", position: [-0.01, 0.83, 0.02] },
    },
    ["headache health", "vertigo"],
  ),
  thyroid: entry(
    "thyroid",
    `${LOCAL}/thyroid.glb`,
    "thyroid.glb",
    "CC-BY-SA 4.0",
    ATLAS_ATTRIBUTION,
    {
      lobe: { label: "Lobe", position: [0.2, 0, 0.3] },
    },
    ["thyroid health", "thyroid function"],
    { position: [0.65, 0.35, 3], fov: 42 },
    "pending",
  ),
  "nose-sinus": entry(
    "nose-sinus",
    `${LOCAL}/nose-sinus.glb`,
    "nose-sinus.glb",
    "CC-BY-SA 4.0",
    ATLAS_ATTRIBUTION,
    {
      "nasal-cavity": { label: "Nasal cavity", position: [0, 0, 0.3] },
    },
    ["sinus health", "nasal health", "congestion"],
    { position: [2.6, 0.8, 1.6], fov: 42 },
    "pending",
  ),
  bladder: entry(
    "bladder",
    hra("urinary-bladder-female/v1.2/assets/3d-vh-f-urinary-bladder.glb"),
    "bladder.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      wall: { label: "Wall", position: [-0.02, 0.0, 0.0] },
    },
    ["bladder health"],
  ),
  spleen: entry(
    "spleen",
    hra("spleen-female/v1.3/assets/3d-vh-f-spleen.glb"),
    "spleen.glb",
    HRA_LICENSE,
    HRA_ATTRIBUTION,
    {
      body: { label: "Body", position: [0.08, 0.34, -0.09] },
    },
    ["spleen health"],
  ),
};

/** Local-review alias for the pickable right-kidney entry above. */
export const RIGHT_KIDNEY_MODEL: OrganModelEntry = MODEL_REGISTRY["right-kidney"];

export function getOrganModel(organId: OrganId): OrganModelEntry {
  return MODEL_REGISTRY[organId];
}

/** Every organ the intelligence layer is allowed to suggest. */
export function registeredOrganIds(): OrganId[] {
  return Object.keys(MODEL_REGISTRY) as OrganId[];
}
