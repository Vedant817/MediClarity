// ADR-0043 Tier 1 — Default-OFF microbiology culture & AST structuring helper.
// Preserves printed organism linkage and S/I/R/MIC values verbatim.
// NEVER computes or overrides CLSI/EUCAST breakpoints (N2) or recommends antibiotics (N1).
import { aiDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

export type AstInterpretation = "S" | "I" | "R" | "SDD" | "UNKNOWN";

export interface AstRowInput {
  readonly organism?: string | null;
  readonly antibiotic: string;
  readonly printedInterpretation?: string | null;
  readonly printedMic?: string | null;
  readonly specimen?: string | null;
}

export interface AstRowOutput {
  readonly organism: string;
  readonly specimen: string | null;
  readonly antibiotic: string;
  readonly interpretation: AstInterpretation;
  readonly printedInterpretation: string;
  readonly printedMic: string | null;
}

export interface CultureAstResult {
  readonly abdmHiType: "DiagnosticReport";
  readonly organisms: readonly string[];
  readonly rows: readonly AstRowOutput[];
  readonly clinicalNote: string;
  readonly disclaimer: string;
}

const NOT_PROVIDED = "not provided by the lab";

function normalizePrintedInterpretation(raw: string | null | undefined): {
  interpretation: AstInterpretation;
  printedInterpretation: string;
} {
  const trimmed = raw?.trim() || "";
  if (!trimmed) return { interpretation: "UNKNOWN", printedInterpretation: NOT_PROVIDED };
  const upper = trimmed.toUpperCase();
  if (upper === "S" || upper === "SENSITIVE" || upper === "SUSCEPTIBLE") {
    return { interpretation: "S", printedInterpretation: trimmed };
  }
  if (upper === "I" || upper === "INTERMEDIATE") {
    return { interpretation: "I", printedInterpretation: trimmed };
  }
  if (upper === "R" || upper === "RESISTANT") {
    return { interpretation: "R", printedInterpretation: trimmed };
  }
  if (upper === "SDD") {
    return { interpretation: "SDD", printedInterpretation: trimmed };
  }
  return { interpretation: "UNKNOWN", printedInterpretation: trimmed };
}

/**
 * Structure printed antimicrobial susceptibility rows verbatim while enforcing
 * explicit organism linkage (missing organism fails closed to prevent invalid
 * multi-organism table shifts).
 */
export function structureCultureAstRows(
  rows: readonly AstRowInput[],
  options: { enabled?: boolean } = {},
): CultureAstResult {
  assertExpansionEnabled("cultureAst", options.enabled ?? false);
  const out: AstRowOutput[] = rows.map((row) => {
    const organism = row.organism?.trim() || "";
    const antibiotic = row.antibiotic?.trim() || "";
    if (!organism) {
      throw new Error(
        "AST row requires an explicit organism name to prevent multi-organism linkage errors",
      );
    }
    if (!antibiotic) {
      throw new Error("AST row requires a printed antibiotic name");
    }
    const { interpretation, printedInterpretation } = normalizePrintedInterpretation(
      row.printedInterpretation,
    );
    return {
      organism,
      specimen: row.specimen?.trim() || null,
      antibiotic,
      interpretation,
      printedInterpretation,
      printedMic: row.printedMic?.trim() || null,
    };
  });

  const organisms = [...new Set(out.map((r) => r.organism))];
  return {
    abdmHiType: "DiagnosticReport",
    organisms,
    rows: out,
    clinicalNote:
      "Antibiotic selection requires a prescribing clinician reviewing the full culture, specimen, and patient history. Lab interpretations are shown verbatim and are never recomputed.",
    disclaimer: aiDisclaimer("summary"),
  };
}
