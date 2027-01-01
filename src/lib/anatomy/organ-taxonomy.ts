/**
 * Closed organ taxonomy for educational 3D visualization.
 * The intelligence layer may ONLY output these ids — never free text —
 * so an ambiguous report degrades to `unknown` instead of a hallucinated
 * organ. Display names use "often discussed with" framing; nothing here
 * is a diagnosis.
 *
 * Dependency-free by design (F-SU-165 pattern): client components like
 * ShareVisualize import display names from here so the public share
 * page does not drag the zod schema module (types.ts) — and its
 * 432KB chunk — into the browser bundle. types.ts re-exports these
 * for existing importers.
 */
export const ORGAN_IDS = [
  "heart",
  "lung",
  "kidney",
  "right-kidney",
  "liver",
  "stomach",
  "intestine",
  "pancreas",
  "brain",
  "thyroid",
  "nose-sinus",
  "bladder",
  "spleen",
] as const;

export type OrganId = (typeof ORGAN_IDS)[number];

export const ORGAN_DISPLAY_NAMES: Record<OrganId, string> = {
  heart: "Heart & circulation",
  lung: "Lungs",
  kidney: "Kidneys",
  "right-kidney": "Right kidney",
  liver: "Liver",
  stomach: "Stomach",
  intestine: "Intestines",
  pancreas: "Pancreas",
  brain: "Brain & head",
  thyroid: "Thyroid",
  "nose-sinus": "Nose & sinuses",
  bladder: "Bladder",
  spleen: "Spleen",
};
