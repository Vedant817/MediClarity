// P6: derived values from one report.
//
// Some useful quantities are arithmetic on results the report already has
// (non-HDL cholesterol, anion gap, albumin-corrected calcium, estimated
// average glucose). They are computed here deterministically, from one
// report's rows only, in the units each formula is defined in. Every value
// carries its formula and source, is labelled as calculated rather than
// measured, and never carries a range, a flag or an interpretation: this is
// not a diagnosis of any condition.
//
// Idea source: MedGemma 2's "calculate clinical scores" capability (Google,
// Dec 2026, HAI-DEF). The formulas are the published ones below; no MedGemma
// code, weights or prompts are used.

export type DerivedInput = { name: string; value: number; unit: string };

export type DerivedValue =
  | {
      id: string;
      label: string;
      status: "ok";
      value: number;
      unit: string;
      formula: string;
      source: { title: string; url: string };
      inputs: DerivedInput[];
    }
  | {
      id: string;
      label: string;
      status: "missing" | "incompatible";
      reason: string;
      required: string[];
    };

export type ReportRow = {
  canonicalName: string;
  value: number;
  ucumUnit?: string | null;
  unit?: string | null;
};

type Requirement = { name: string; unit: string };

type Definition = {
  id: string;
  label: string;
  unit: string;
  formula: string;
  source: { title: string; url: string };
  requires: Requirement[];
  compute: (values: Record<string, number>) => number;
};

const SOURCES = {
  nonHdl: {
    title: "Non-HDL cholesterol (total cholesterol minus HDL)",
    url: "https://www.ncbi.nlm.nih.gov/books/NBK459266/",
  },
  anionGap: {
    title: "Anion gap = Na - (Cl + HCO3)",
    url: "https://www.ncbi.nlm.nih.gov/books/NBK482482/",
  },
  correctedCalcium: {
    title: "Payne et al., corrected calcium = Ca + 0.8 x (4.0 - albumin), BMJ 1973",
    url: "https://pubmed.ncbi.nlm.nih.gov/4740832/",
  },
  eag: {
    title: "Nathan et al., eAG = 28.7 x A1c - 46.7, Diabetes Care 2008",
    url: "https://pubmed.ncbi.nlm.nih.gov/18342341/",
  },
} as const;

const DEFINITIONS: Definition[] = [
  {
    id: "non_hdl",
    label: "Non-HDL cholesterol",
    unit: "mmol/L",
    formula: "total cholesterol - HDL",
    source: SOURCES.nonHdl,
    requires: [
      { name: "Total Cholesterol", unit: "mmol/L" },
      { name: "HDL Cholesterol", unit: "mmol/L" },
    ],
    compute: ({ TotalCholesterol, HDLCholesterol }) => TotalCholesterol - HDLCholesterol,
  },
  {
    id: "anion_gap",
    label: "Anion gap",
    unit: "mmol/L",
    formula: "sodium - (chloride + bicarbonate)",
    source: SOURCES.anionGap,
    requires: [
      { name: "Sodium", unit: "mmol/L" },
      { name: "Chloride", unit: "mmol/L" },
      { name: "Bicarbonate", unit: "mmol/L" },
    ],
    compute: ({ Sodium, Chloride, Bicarbonate }) => Sodium - (Chloride + Bicarbonate),
  },
  {
    id: "corrected_calcium",
    label: "Albumin-corrected calcium",
    unit: "mg/dL",
    formula: "calcium + 0.8 x (4.0 - albumin)",
    source: SOURCES.correctedCalcium,
    requires: [
      { name: "Calcium", unit: "mg/dL" },
      { name: "Albumin", unit: "g/dL" },
    ],
    compute: ({ Calcium, Albumin }) => Calcium + 0.8 * (4 - Albumin),
  },
  {
    id: "eag",
    label: "Estimated average glucose",
    unit: "mg/dL",
    formula: "28.7 x HbA1c - 46.7",
    source: SOURCES.eag,
    requires: [{ name: "HbA1c", unit: "%" }],
    compute: ({ HbA1c }) => 28.7 * HbA1c - 46.7,
  },
];

function keyOf(name: string): string {
  return name.replace(/[^A-Za-z0-9]/g, "");
}

function round(value: number): number {
  return Number(value.toFixed(2));
}

function rowFor(
  rows: ReportRow[],
  requirement: Requirement,
): { value: number } | { problem: "missing" | "incompatible"; reason: string } {
  const matching = rows.filter((row) => row.canonicalName === requirement.name);
  if (matching.length === 0)
    return { problem: "missing", reason: `${requirement.name} is not in this report` };
  const units = new Set(
    matching.map((row) => (row.ucumUnit ?? row.unit ?? "").trim().toLowerCase()),
  );
  if (units.size > 1) {
    return {
      problem: "incompatible",
      reason: `${requirement.name} appears with more than one unit in this report`,
    };
  }
  const [unit] = [...units];
  if (unit !== requirement.unit.toLowerCase()) {
    const display = (matching[0].ucumUnit ?? matching[0].unit ?? "").trim();
    return {
      problem: "incompatible",
      reason: `${requirement.name} is in ${display || "an unknown unit"}, the formula needs ${requirement.unit}`,
    };
  }
  const values = new Set(matching.map((row) => round(row.value)));
  if (values.size > 1) {
    return {
      problem: "incompatible",
      reason: `${requirement.name} appears twice with different values`,
    };
  }
  return { value: matching[0].value };
}

/** Derived values for one report. Never throws on odd rows. */
export function deriveValues(rows: ReportRow[]): DerivedValue[] {
  const safeRows = Array.isArray(rows)
    ? rows.filter(
        (row) =>
          row &&
          typeof row.canonicalName === "string" &&
          typeof row.value === "number" &&
          Number.isFinite(row.value),
      )
    : [];

  return DEFINITIONS.map((definition): DerivedValue => {
    const collected: Record<string, number> = {};
    const inputs: DerivedInput[] = [];
    for (const requirement of definition.requires) {
      const result = rowFor(safeRows, requirement);
      if ("problem" in result) {
        return {
          id: definition.id,
          label: definition.label,
          status: result.problem,
          reason: result.reason,
          required: definition.requires.map((item) => item.name),
        };
      }
      collected[keyOf(requirement.name)] = result.value;
      inputs.push({ name: requirement.name, value: result.value, unit: requirement.unit });
    }
    const value = definition.compute(collected);
    if (!Number.isFinite(value)) {
      return {
        id: definition.id,
        label: definition.label,
        status: "incompatible",
        reason: "The inputs did not produce a usable number",
        required: definition.requires.map((item) => item.name),
      };
    }
    return {
      id: definition.id,
      label: definition.label,
      status: "ok",
      value: round(value),
      unit: definition.unit,
      formula: definition.formula,
      source: definition.source,
      inputs,
    };
  });
}
