// SEO explainer content for common Indian lab tests (Goal 7/7).
// Educational only: no reference-range claims (ranges always come from
// the reader's own report), no diagnosis or triage language.
export type LabTestInfo = {
  slug: string;
  name: string;
  shortName: string;
  measures: string;
  commonlyPrintedUnits: string[];
  whyRepeated: string;
};

export const LAB_TESTS: LabTestInfo[] = [
  {
    slug: "hba1c",
    name: "HbA1c (Glycated Haemoglobin)",
    shortName: "HbA1c",
    measures:
      "The percentage of haemoglobin that has glucose attached to it. Because red blood cells live about three months, it reflects average blood sugar over recent weeks rather than a single moment.",
    commonlyPrintedUnits: ["%"],
    whyRepeated:
      "Doctors often repeat HbA1c after a few months to see whether average sugar has moved since the last report. MediClarity charts your own HbA1c values over time, in the unit your lab printed.",
  },
  {
    slug: "tsh",
    name: "TSH (Thyroid Stimulating Hormone)",
    shortName: "TSH",
    measures:
      "A pituitary signal that tells the thyroid how much hormone to make. Labs also commonly print free T3 and free T4 alongside it.",
    commonlyPrintedUnits: ["mIU/L", "µIU/mL", "uIU/mL"],
    whyRepeated:
      "TSH is often rechecked after thyroid dose changes or at regular intervals. Trends are only meaningful against the range printed on your own report, which MediClarity keeps attached to each value.",
  },
  {
    slug: "lipid-profile",
    name: "Lipid Profile",
    shortName: "Lipid Profile",
    measures:
      "A panel of blood fats: total cholesterol, LDL, HDL, triglycerides, and often VLDL. It describes fat levels in the blood, not an organ by itself.",
    commonlyPrintedUnits: ["mg/dL", "mmol/L"],
    whyRepeated:
      "Lipids are tracked over months, especially after lifestyle or medicine changes. Indian labs commonly print mg/dL while some labs print mmol/L — MediClarity converts for trends and keeps your printed unit on each report.",
  },
  {
    slug: "cbc",
    name: "Complete Blood Count (CBC)",
    shortName: "CBC",
    measures:
      "Counts and sizes of blood cells: haemoglobin, white cell count and types, platelets, and red-cell indices such as MCV and RDW.",
    commonlyPrintedUnits: ["g/dL (haemoglobin)", "10^3/µL (counts)", "fL (indices)"],
    whyRepeated:
      "CBC is one of the most repeated tests in routine care. Seeing your haemoglobin and counts trend next to the printed range from each lab makes changes easier to discuss at your next visit.",
  },
  {
    slug: "vitamin-d",
    name: "Vitamin D (25-OH Vitamin D)",
    shortName: "Vitamin D",
    measures:
      "The storage form of vitamin D measured in blood. Sun exposure, diet and supplements all influence it over time.",
    commonlyPrintedUnits: ["ng/mL", "nmol/L"],
    whyRepeated:
      "Levels move slowly, so repeat testing after some months shows whether supplementation or lifestyle changes have moved your value. Always compare against the range printed on your own report.",
  },
  {
    slug: "vitamin-b12",
    name: "Vitamin B12",
    shortName: "Vitamin B12",
    measures:
      "Blood level of vitamin B12, a vitamin your body needs for red blood cells and nerves. It is frequently checked alongside CBC and thyroid tests.",
    commonlyPrintedUnits: ["pg/mL", "pmol/L"],
    whyRepeated:
      "B12 is rechecked after supplementation or diet changes. MediClarity keeps each result with its printed range and unit so retests from different labs stay comparable.",
  },
  {
    slug: "lft-kft",
    name: "Liver & Kidney Function (LFT / KFT)",
    shortName: "LFT & KFT",
    measures:
      "Panels that describe how liver enzymes and kidney markers (such as creatinine and urea) appear in blood. They are screening/trend panels, not a diagnosis of any single condition.",
    commonlyPrintedUnits: ["U/L (enzymes)", "mg/dL (creatinine, urea)", "µmol/L"],
    whyRepeated:
      "Kidney and liver markers are trended over time, especially when medicines or blood pressure affect them. MediClarity charts each marker against the range your lab printed on that report.",
  },
];

export function labTestBySlug(slug: string): LabTestInfo | undefined {
  return LAB_TESTS.find((t) => t.slug === slug);
}
