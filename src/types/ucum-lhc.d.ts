// Minimal declarations for @lhncbc/ucum-lhc (no types are published).
declare module "@lhncbc/ucum-lhc" {
  export interface UcumValidationResult {
    status: "valid" | "invalid" | "error";
    ucumCode?: string;
    msg?: string[];
  }

  export interface UcumConversionResult {
    status: "succeeded" | "failed" | "error";
    toVal?: number | null;
    msg?: string[];
    code?: string;
  }

  export interface UcumConversionOptions {
    suggest?: boolean;
    molecularWeight?: number | null;
    charge?: number | null;
  }

  export class UcumLhcUtils {
    static getInstance(): UcumLhcUtils;
    validateUnitString(unitCode: string, suggest?: boolean): UcumValidationResult;
    convertUnitTo(
      fromUnitCode: string,
      fromVal: number,
      toUnitCode: string,
      options?: UcumConversionOptions,
    ): UcumConversionResult;
  }
}
