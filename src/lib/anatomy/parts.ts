import type { OrganId, VisualizationSuggestion } from "./types.ts";

/**
 * Named structures in the vendored atlas files. Optimized lung and brain files
 * merge many structures, so a remaining node name there is NOT a region.
 * A part may be explored even if no report text mentions it.
 */
export type AnatomyPart = {
  label: string;
  nodes: string[];
  phrase?: RegExp;
  side?: "left" | "right";
};

function part(
  label: string,
  names: string[],
  phrase: RegExp,
  side?: AnatomyPart["side"],
): AnatomyPart {
  return { label, nodes: names.map((name) => "VH_F_" + name), phrase, side };
}

// A missing phrase means manual exploration only. Never use a context
// structure or an entire unsegmented gland as a report-selected location.
function atlas(label: string, names: string[], phrase?: RegExp): AnatomyPart {
  return { label, nodes: names.map((name) => "ZA_" + name), phrase };
}

/**
 * Verified node names in the local-only HRA right-kidney file
 * (output/atlas-review/right-kidney.glb, kidney-female-right v1.3): the exact
 * right-side twins of the left kidney catalog below. Registered as the
 * "right-kidney" organ's own catalog (not unioned into "kidney"):
 * AnatomyStage.prepare() rejects a scene missing any catalogued node, and
 * the shipped left scene has none of these nodes. The papilla/pyramid a-j
 * fragments and the renal column node are not bound — fragments are not
 * independently verified structures.
 */
export const RIGHT_KIDNEY_PARTS: AnatomyPart[] = [
  part(
    "Right kidney cortex",
    ["outer_cortex_of_kidney_R"],
    /\b(?:right (?:renal|kidney) cortex|cortex of (?:the )?right kidney)\b/i,
    "right",
  ),
  part(
    "Right kidney capsule",
    ["kidney_capsule_R"],
    /\b(?:right (?:renal|kidney) capsule|capsule of (?:the )?right kidney)\b/i,
    "right",
  ),
  part(
    "Right kidney hilum",
    ["hilum_of_kidney_R"],
    /\b(?:right (?:renal|kidney) hilum|hilum of (?:the )?right kidney)\b/i,
    "right",
  ),
];

const catalog: Partial<Record<OrganId, AnatomyPart[]>> = {
  thyroid: [
    atlas("Thyroid gland", ["Thyroid_gland"]),
    atlas("Thyroid cartilage", ["Thyroid_cartilage"]),
    atlas("Cricoid cartilage", ["Cricoid_cartilage"]),
  ],
  stomach: [
    atlas("Outer surface", ["Stomach"]),
    atlas(
      "Stomach lining",
      ["Mucosa_of_stomach"],
      /\b(?:gastric mucosa|stomach lining|lining of (?:the )?stomach)\b/i,
    ),
  ],
  "nose-sinus": [
    atlas("Frontal sinus", ["Sinus_of_frontal_bone"], /\bfrontal sinus(?:es)?\b/i),
    atlas("Sphenoid sinus", ["Sinus_of_sphenoid_bone"], /\bsphenoid(?:al)? sinus(?:es)?\b/i),
    atlas(
      "Ethmoid air cells",
      ["Anterior", "Middle", "Posterior"].flatMap((group) =>
        ["_l", "_r"].map((side) => group + "_cells_of_ethmoid_bone" + side),
      ),
      /\bethmoid(?:al)? (?:air cells|sinuses)\b/i,
    ),
    atlas("Nasal lining", ["Mucosa_of_nasal_cavity"], /\bnasal (?:mucosa|lining)\b/i),
    atlas("Septal cartilage", ["Nasal_septal_cartilage"], /\bnasal septal cartilage\b/i),
    atlas("Nasal bones", ["Nasal_bone_l", "Nasal_bone_r"]),
    atlas("Outer nasal cartilages", [
      "Major_alar_cartilage_l",
      "Major_alar_cartilage_r",
      "Lateral_process_of_nasal_septal_cartilage_l",
      "Lateral_process_of_nasal_septal_cartilage_r",
    ]),
  ],
  heart: [
    part("Left ventricle", ["left_ventricle"], /\bleft (?:cardiac )?ventricle\b/i, "left"),
    part("Right ventricle", ["right_ventricle"], /\bright (?:cardiac )?ventricle\b/i, "right"),
    part("Left atrium", ["left_cardiac_atrium"], /\bleft (?:cardiac )?atrium\b/i, "left"),
    part("Right atrium", ["right_cardiac_atrium"], /\bright (?:cardiac )?atrium\b/i, "right"),
    part("Mitral valve", ["mitral_valve"], /\bmitral valve\b/i),
    part("Aortic valve", ["aortic_valve"], /\baortic valve\b/i),
    part("Tricuspid valve", ["tricuspid_valve"], /\btricuspid valve\b/i),
    part("Pulmonary valve", ["pulmonary_valve"], /\bpulmonary valve\b/i),
  ],
  liver: [
    part(
      "Right lobe",
      [
        "right_anterosuperior_segment",
        "right_posteroinferior_segment",
        "right_posterosuperior_segment",
        "right_anteroinferior_segment",
      ],
      /\b(?:right (?:(?:liver|hepatic) lobe|lobe of (?:the )?liver)|liver:? right lobe)\b/i,
      "right",
    ),
    part(
      "Left lobe",
      [
        "left_anterolateral_segment",
        "left_superomedial_segment",
        "left_superomedial_segment1",
        "left_inferomedial_segment",
      ],
      /\b(?:left (?:(?:liver|hepatic) lobe|lobe of (?:the )?liver)|liver:? left lobe)\b/i,
      "left",
    ),
    part("Caudate lobe", ["caudate_lobe"], /\bcaudate lobe(?: of (?:the )?liver)?\b/i),
  ],
  pancreas: [
    part(
      "Head",
      ["head_of_pancreas"],
      /\b(?:(?:pancreatic|pancreas:?) head|head of (?:the )?pancreas)\b/i,
    ),
    part(
      "Neck",
      ["neck_of_pancreas"],
      /\b(?:(?:pancreatic|pancreas:?) neck|neck of (?:the )?pancreas)\b/i,
    ),
    part(
      "Body",
      ["body_of_pancreas"],
      /\b(?:(?:pancreatic|pancreas:?) body|body of (?:the )?pancreas)\b/i,
    ),
    part(
      "Tail",
      ["tail_of_pancreas"],
      /\b(?:(?:pancreatic|pancreas:?) tail|tail of (?:the )?pancreas)\b/i,
    ),
  ],
  intestine: [
    part("Ascending colon", ["ascending_colon"], /\bascending colon\b/i),
    part("Transverse colon", ["transverse_colon"], /\btransverse colon\b/i),
    part("Descending colon", ["descending_colon"], /\bdescending colon\b/i),
    part("Sigmoid colon", ["sigmoid_colon"], /\bsigmoid colon\b/i),
    part("Rectum", ["rectum"], /\brectum\b/i),
    part("Cecum", ["caecum"], /\bca?ecum\b/i),
  ],
  kidney: [
    part(
      "Left kidney cortex",
      ["outer_cortex_of_kidney_L"],
      /\b(?:left (?:renal|kidney) cortex|cortex of (?:the )?left kidney)\b/i,
      "left",
    ),
    part(
      "Left kidney capsule",
      ["kidney_capsule_L"],
      /\b(?:left (?:renal|kidney) capsule|capsule of (?:the )?left kidney)\b/i,
      "left",
    ),
    part(
      "Left kidney hilum",
      ["hilum_of_kidney_L"],
      /\b(?:left (?:renal|kidney) hilum|hilum of (?:the )?left kidney)\b/i,
      "left",
    ),
  ],
  "right-kidney": RIGHT_KIDNEY_PARTS,
  bladder: [
    part(
      "Dome",
      ["fundus_of_urinary_bladder_dome"],
      /\b(?:bladder dome|dome of (?:the )?(?:urinary )?bladder)\b/i,
    ),
    part(
      "Base",
      ["fundus_of_urinary_bladder_base"],
      /\b(?:bladder base|base of (?:the )?(?:urinary )?bladder)\b/i,
    ),
    part(
      "Trigone",
      ["trigone_of_urinary_bladder"],
      /\b(?:bladder trigone|trigone of (?:the )?(?:urinary )?bladder)\b/i,
    ),
  ],
  spleen: [
    part("Hilum", ["hilum_of_spleen"], /\b(?:splenic hilum|hilum of (?:the )?spleen)\b/i),
    part(
      "Gastric surface",
      ["gastric_surface_of_spleen"],
      /\bgastric surface of (?:the )?spleen\b/i,
    ),
    part("Renal surface", ["renal_surface_of_spleen"], /\brenal surface of (?:the )?spleen\b/i),
  ],
};

export function partsFor(organ: OrganId): AnatomyPart[] {
  return catalog[organ] ?? [];
}

export function partKey(item: AnatomyPart) {
  return item.label.toLowerCase().replaceAll(" ", "-");
}

/**
 * Never use the first available part as a fallback for an old pin. The organ
 * must match too: right-kidney parts resolve only under "right-kidney" and
 * left-kidney parts only under "kidney", on top of the side/evidence checks.
 */
export function reportPart(
  suggestion: Pick<VisualizationSuggestion, "organId" | "subRegion" | "evidence" | "laterality">,
) {
  return partsFor(suggestion.organId).find(
    (item) =>
      partKey(item) === suggestion.subRegion &&
      (item.side ?? "unknown") === suggestion.laterality &&
      suggestion.evidence.some((line) => {
        const phrase = /^Text: "([^"]+)"$/.exec(line)?.[1];
        return phrase && item.phrase?.exec(phrase)?.[0] === phrase;
      }),
  );
}
