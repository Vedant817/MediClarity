// LOINC candidate lookup for the curated analyte table (P4 T4.1).
//
// Provenance: candidates come from the NLM Clinical Table Search Service
// (https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search), the public
// LOINC search API. This script never invents a code: it prints what the
// service returns for a curation spec, and a human (or verifier) picks.
//
// Usage: node scripts/agent/loinc-lookup.mjs [outFile]
//   prints one line per analyte: slug  CODE  long-name  (search term + fragment)
//   and writes the full candidate set to outFile (default .local-fixtures/loinc-candidates.json)
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const API = "https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search";
const DF = ["LONG_COMMON_NAME", "SHORTNAME", "COMPONENT", "PROPERTY"].join(",");

// slug: stable snake_case id used by the table. term: what is searched for.
// fragment: the long-name fragment that must appear for a candidate to count as
// a match. Where several rows share a fragment (mass vs substance concentration)
// the script keeps them all; the table picks one per analyte.
export const SPEC = [
  {
    slug: "glucose_fasting",
    term: "fasting glucose serum plasma",
    fragment: "Fasting glucose [Mass/volume] in Serum or Plasma",
    code: "1558-6",
  },
  {
    slug: "glucose_pp",
    term: "glucose 2 hours post meal serum plasma",
    fragment: "Glucose [Mass/volume] in Serum or Plasma --2 hours post meal",
    code: "1521-4",
  },
  {
    slug: "glucose_random",
    term: "glucose serum plasma mass volume",
    fragment: "Glucose [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "hba1c",
    term: "hemoglobin a1c hemoglobin total blood",
    fragment: "Hemoglobin A1c/Hemoglobin.total in Blood",
    code: "4548-4",
  },
  {
    slug: "cholesterol_total",
    term: "cholesterol serum plasma mass volume",
    fragment: "Cholesterol [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "cholesterol_ldl",
    term: "cholesterol LDL mass volume serum plasma",
    fragment: "Cholesterol in LDL [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "cholesterol_hdl",
    term: "cholesterol HDL mass volume serum plasma",
    fragment: "Cholesterol in HDL [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "triglycerides",
    term: "triglyceride mass volume serum plasma",
    fragment: "Triglyceride [Mass/volume]",
  },
  {
    slug: "cholesterol_vldl",
    term: "cholesterol VLDL mass volume",
    fragment: "Cholesterol in VLDL [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "cholesterol_non_hdl",
    term: "cholesterol non HDL mass volume",
    fragment: "Cholesterol non HDL [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "creatinine",
    term: "creatinine mass volume serum plasma",
    fragment: "Creatinine [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "urea",
    term: "urea mass volume serum plasma",
    fragment: "Urea [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "bun",
    term: "urea nitrogen serum plasma mass volume",
    fragment: "Urea nitrogen [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "urate",
    term: "urate mass volume serum plasma",
    fragment: "Urate [Mass/volume] in Serum or Plasma",
  },
  { slug: "egfr", term: "glomerular filtration rate CKD-EPI 2021", fragment: "CKD-EPI 2021" },
  {
    slug: "sodium",
    term: "sodium moles volume serum plasma",
    fragment: "Sodium [Moles/volume] in Serum or Plasma",
  },
  {
    slug: "potassium",
    term: "potassium moles volume serum plasma",
    fragment: "Potassium [Moles/volume] in Serum or Plasma",
  },
  {
    slug: "chloride",
    term: "chloride moles volume serum plasma",
    fragment: "Chloride [Moles/volume] in Serum or Plasma",
  },
  {
    slug: "calcium",
    term: "calcium mass volume serum plasma",
    fragment: "Calcium [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "phosphate",
    term: "phosphate mass volume serum plasma",
    fragment: "Phosphate [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "bilirubin_total",
    term: "bilirubin total mass volume serum plasma",
    fragment: "Bilirubin.total [Mass/volume]",
  },
  {
    slug: "bilirubin_direct",
    term: "bilirubin direct mass volume serum plasma",
    fragment: "Bilirubin.direct [Mass/volume]",
  },
  {
    slug: "bilirubin_indirect",
    term: "bilirubin indirect mass volume",
    fragment: "Bilirubin.indirect [Mass/volume] in Serum or Plasma",
    code: "1971-1",
  },
  {
    slug: "ast",
    term: "aspartate aminotransferase enzymatic activity volume serum plasma",
    fragment: "Aspartate aminotransferase [Enzymatic activity/volume]",
  },
  {
    slug: "alt",
    term: "alanine aminotransferase enzymatic activity volume serum plasma",
    fragment: "Alanine aminotransferase [Enzymatic activity/volume]",
  },
  {
    slug: "alp",
    term: "alkaline phosphatase enzymatic activity volume serum plasma",
    fragment: "Alkaline phosphatase [Enzymatic activity/volume]",
  },
  {
    slug: "ggt",
    term: "gamma glutamyl transferase enzymatic activity volume",
    fragment: "Gamma glutamyl transferase [Enzymatic activity/volume] in Serum or Plasma",
  },
  {
    slug: "total_protein",
    term: "protein mass volume serum plasma",
    fragment: "Protein [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "albumin",
    term: "albumin mass volume serum plasma",
    fragment: "Albumin [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "globulin",
    term: "globulin calculation",
    fragment: "Globulin [Mass/volume] in Serum by calculation",
    code: "10834-0",
  },
  {
    slug: "albumin_globulin_ratio",
    term: "albumin globulin mass ratio",
    fragment: "Albumin/Globulin [Mass Ratio] in Serum or Plasma",
  },
  {
    slug: "tsh",
    term: "thyrotropin units volume serum plasma",
    fragment: "Thyrotropin [Units/volume] in Serum or Plasma",
  },
  {
    slug: "ft4",
    term: "thyroxine free moles volume serum plasma",
    fragment: "Thyroxine (T4) free [Moles/volume] in Serum or Plasma",
  },
  {
    slug: "ft3",
    term: "triiodothyronine free moles volume serum plasma",
    fragment: "Triiodothyronine (T3) Free [Moles/volume] in Serum or Plasma",
  },
  {
    slug: "t4",
    term: "thyroxine total mass volume serum plasma",
    fragment: "Thyroxine (T4) [Mass/volume] in Serum or Plasma",
    code: "3026-2",
  },
  {
    slug: "t3",
    term: "triiodothyronine total mass volume serum plasma",
    fragment: "Triiodothyronine (T3) [Mass/volume] in Serum or Plasma",
    code: "3053-6",
  },
  {
    slug: "anti_tpo",
    term: "thyroperoxidase antibody units volume",
    fragment: "Thyroperoxidase Ab [Units/volume] in Serum or Plasma",
    code: "8099-4",
  },
  {
    slug: "hemoglobin",
    term: "hemoglobin mass volume blood",
    fragment: "Hemoglobin [Mass/volume] in Blood",
  },
  {
    slug: "rbc",
    term: "erythrocyte count blood",
    fragment: "Erythrocytes [#/volume] in Blood by Automated count",
    code: "789-8",
  },
  {
    slug: "wbc",
    term: "leukocytes number volume blood automated count",
    fragment: "Leukocytes [#/volume] in Blood by Automated count",
    code: "6690-2",
  },
  {
    slug: "platelets",
    term: "platelets number volume blood",
    fragment: "Platelets [#/volume] in Blood by Automated count",
    code: "777-3",
  },
  {
    slug: "hematocrit",
    term: "hematocrit volume fraction blood",
    fragment: "Hematocrit [Volume Fraction] of Blood by Automated count",
    code: "4544-3",
  },
  {
    slug: "mcv",
    term: "MCV entitic mean volume red blood cells automated count",
    fragment: "MCV [Entitic mean volume] in Red Blood Cells",
  },
  { slug: "mch", term: "MCH entitic mass automated count", fragment: "MCH [Entitic mass]" },
  {
    slug: "mchc",
    term: "MCHC entitic mass volume red blood cells automated count",
    fragment: "MCHC [Entitic Mass/volume] in Red Blood Cells",
  },
  {
    slug: "rdw",
    term: "Erythrocyte distribution width Ratio",
    fragment: "Erythrocyte [DistWidth] in Blood by Automated count",
    code: "788-0",
  },
  {
    slug: "neutrophils_pct",
    term: "neutrophils/100 leukocytes",
    fragment: "Neutrophils/Leukocytes in Blood by Automated count",
    code: "770-8",
  },
  {
    slug: "lymphocytes_pct",
    term: "lymphocytes/100 leukocytes",
    fragment: "Lymphocytes/Leukocytes in Blood by Automated count",
    code: "736-9",
  },
  {
    slug: "monocytes_pct",
    term: "monocytes/100 leukocytes",
    fragment: "Monocytes/Leukocytes in Blood by Automated count",
    code: "5905-5",
  },
  {
    slug: "eosinophils_pct",
    term: "eosinophils/100 leukocytes",
    fragment: "Eosinophils/Leukocytes in Blood by Automated count",
    code: "713-8",
  },
  {
    slug: "basophils_pct",
    term: "basophils/leukocytes",
    fragment: "Basophils/Leukocytes in Blood by Automated count",
    code: "706-2",
  },
  {
    slug: "neutrophils_abs",
    term: "neutrophils number volume blood automated count",
    fragment: "Neutrophils [#/volume] in Blood",
  },
  {
    slug: "lymphocytes_abs",
    term: "lymphocytes number volume blood automated count",
    fragment: "Lymphocytes [#/volume] in Blood",
  },
  {
    slug: "esr",
    term: "erythrocyte sedimentation rate westergren",
    fragment: "Erythrocyte [Sedimentation Rate] in Blood",
  },
  {
    slug: "crp",
    term: "C reactive protein mass volume serum plasma",
    fragment: "C reactive protein [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "hs_crp",
    term: "C reactive protein high sensitivity serum plasma",
    fragment: "C reactive protein [Mass/volume] in Serum or Plasma by High sensitivity method",
    code: "30522-7",
  },
  {
    slug: "vitamin_d_25oh",
    term: "25 hydroxyvitamin D total mass volume serum plasma",
    fragment: "25-Hydroxyvitamin D3+25-Hydroxyvitamin D2 [Mass/volume] in Serum or Plasma",
    code: "62292-8",
  },
  {
    slug: "vitamin_b12",
    term: "cobalamin vitamin B12 mass volume serum plasma",
    fragment: "Cobalamin (Vitamin B12)",
  },
  {
    slug: "folate",
    term: "folate mass volume serum plasma",
    fragment: "Folate [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "iron",
    term: "iron mass volume serum plasma",
    fragment: "Iron [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "ferritin",
    term: "ferritin mass volume serum plasma",
    fragment: "Ferritin [Mass/volume]",
  },
  {
    slug: "tibc",
    term: "iron binding capacity serum plasma",
    fragment: "Iron binding capacity [Mass/volume] in Serum or Plasma",
    code: "2500-7",
  },
  { slug: "urine_ph", term: "pH urine", fragment: "pH of Urine", code: "2756-5" },
  {
    slug: "urine_specific_gravity",
    term: "specific gravity urine",
    fragment: "Specific gravity of Urine",
  },
  {
    slug: "urine_protein",
    term: "protein mass volume urine",
    fragment: "Protein [Mass/volume] in Urine",
  },
  {
    slug: "urine_glucose",
    term: "glucose mass volume urine",
    fragment: "Glucose [Mass/volume] in Urine",
  },
  {
    slug: "psa_total",
    term: "prostate specific antigen mass volume serum plasma",
    fragment: "Prostate specific Ag [Mass/volume] in Serum or Plasma",
    code: "2857-1",
  },
  { slug: "inr", term: "INR platelet poor plasma", fragment: "INR in Platelet poor plasma" },
  {
    slug: "prothrombin_time",
    term: "prothrombin time platelet poor plasma coagulation assay",
    fragment: "Prothrombin time (PT) in Platelet poor plasma",
  },
  {
    slug: "mpv",
    term: "platelet entitic mean volume blood automated count",
    fragment: "Platelet [Entitic mean volume] in Blood",
  },
  {
    slug: "magnesium",
    term: "magnesium mass volume serum plasma",
    fragment: "Magnesium [Mass/volume] in Serum or Plasma",
  },
  {
    slug: "lactate",
    term: "lactate moles volume blood",
    fragment: "Lactate [Moles/volume] in Blood",
  },
  {
    slug: "troponin_i_cardiac",
    term: "troponin I cardiac mass volume serum plasma",
    fragment: "Troponin I.cardiac [Mass/volume]",
  },
  {
    slug: "carbon_dioxide",
    term: "bicarbonate moles volume serum plasma",
    fragment: "Bicarbonate [Moles/volume] in Serum or Plasma",
  },
];

async function search(term) {
  const url = `${API}?terms=${encodeURIComponent(term)}&maxList=12&df=${DF}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "MediClarity-agent/0.1 LOINC curation" },
  });
  if (!response.ok) throw new Error(`loinc lookup failed: ${response.status}`);
  const [total, codes, , rows] = await response.json();
  return { total, codes, rows };
}

const out = [];
for (const item of SPEC) {
  const { total, codes, rows } = await search(item.code ? item.code : item.term);
  const candidates = codes.map((code, i) => ({
    loinc: code,
    longName: rows[i][0],
    shortName: rows[i][1],
    component: rows[i][2],
    property: rows[i][3],
  }));
  // The service includes deprecated codes; their long name says so. A curated
  // table must never map an analyte onto a retired code.
  const live = candidates.filter((c) => !c.longName.startsWith("Deprecated"));
  // A spec entry with an explicit `code` is resolved by code lookup: the service
  // returns that code's current long name, which is the verification step. The
  // fragment must still appear, otherwise the code names something else.
  const searched = item.code ? live.filter((c) => c.loinc === item.code) : live;
  const matches = searched.filter((c) => c.longName.includes(item.fragment));
  out.push({ ...item, total, matches, candidates });
  if (item.code && matches.length === 0) {
    const got = searched[0]?.longName ?? "(code not found)";
    console.log(
      `${item.slug.padEnd(24)} !!! code ${item.code} = "${got}" does not match "${item.fragment}"`,
    );
  }
  if (matches.length) {
    console.log(`${item.slug.padEnd(24)} ${matches[0].loinc}  ${matches[0].longName}`);
    for (const extra of matches.slice(1))
      console.log(`${" ".repeat(24)} ${extra.loinc}  ${extra.longName}`);
  } else {
    console.log(
      `${item.slug.padEnd(24)} !! no match for "${item.fragment}" among ${codes.length}/${total}`,
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
}

const outFile = process.argv[2] ?? ".local-fixtures/loinc-candidates.json";
// A fresh clone has no .local-fixtures/ yet (it is gitignored); create it so the
// script works before any other tool has written scratch state.
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify(out, null, 2));
console.log(
  `\nwrote ${outFile}; ${out.filter((o) => o.matches.length === 0).length} analytes without a match`,
);
