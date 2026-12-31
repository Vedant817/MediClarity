// P8 T8.8 — Pure TypeScript FHIR R4 Bundle importer.
//
// Maps incoming FHIR R4 `Bundle` `Observation` entries into MediClarity's
// `NormalizedLab` shape (`source: "fhir"`).
//
// Safety invariants enforced here:
// - Fail-closed LOINC reverse-mapping (N3): LOINC codes are accepted ONLY when
//   present in the curated analyte table (`getAnalyteByLoinc`). Unknown LOINCs
//   become `MC-UNMAPPED-<hash>` local codes with the original coding preserved
//   in metadata (`sourceCodings`), never invented or silently remapped.
// - No invented reference ranges (N2): `referenceRangeSource: "lab_provided"`
//   is set ONLY when `Observation.referenceRange` is present with a bound or
//   text; otherwise `referenceRangeSource: "not_provided"` and `flag: "unknown"`
//   (ignoring any external `interpretation` that lacks a reference range).
// - Bounded & safe against malformed input: enforces max entry count (default
//   500), rejects non-Bundle or malformed structures cleanly, and emits zero PHI
//   in errors or warnings.

import { unmappedAnalyteCode } from "../analyte-mapper.ts";
import { getAnalyteByLocalCode, getAnalyteByLoinc, type Analyte } from "../analyte-table.ts";
import { LOCAL_ANALYTE_SYSTEM } from "../fhir.ts";
import { NORMALIZATION_VERSION, type NormalizedLab } from "../labs.ts";
import { tableReviewState } from "../loinc.ts";
import { parsePrintedRange } from "../range-parse.ts";
import { toUcumUnit } from "../ucum.ts";

export const FHIR_IMPORT_MAX_ENTRIES = 500;
export const FHIR_IMPORT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB

const LOINC_SYSTEM = "http://loinc.org";
const UCUM_SYSTEM = "http://unitsofmeasure.org";
const LOCAL_CODE_SHAPE = /^MC-[A-Z0-9-]+$/;

export type FhirImportErrorCode =
  | "INVALID_JSON"
  | "PAYLOAD_TOO_LARGE"
  | "INVALID_BUNDLE"
  | "TOO_MANY_ENTRIES"
  | "MALFORMED_ENTRY"
  | "MALFORMED_OBSERVATION";

export class FhirImportError extends Error {
  readonly code: FhirImportErrorCode;

  constructor(code: FhirImportErrorCode, message: string) {
    super(message);
    this.name = "FhirImportError";
    this.code = code;
  }
}

export type FhirSourceCoding = {
  system?: string;
  code?: string;
  display?: string;
};

export type ImportedFhirLab = NormalizedLab & {
  /** Original codings from `Observation.code.coding`, preserved as metadata. */
  sourceCodings: FhirSourceCoding[];
  /** Present when an external LOINC code was not found in the curated table. */
  unmappedExternalLoinc?: string;
  /** Original FHIR Observation id / fullUrl when provided. */
  sourceResourceId?: string;
  /**
   * F12 dedupe identity: the source resource id when present, else a
   * computed key (code + effective instant + value + unit). Distinct
   * visits (different instants) never share an identity.
   */
  sourceIdentity: string;
  /** Source revision (`meta.versionId`), default "1". Higher wins within a bundle. */
  sourceRevision: string;
};

/** Compare source revisions: numeric when both parse as integers, else lexicographic. */
export function compareSourceRevision(a: string, b: string): number {
  const na = Number.parseInt(a, 10);
  const nb = Number.parseInt(b, 10);
  if (
    Number.isFinite(na) &&
    Number.isFinite(nb) &&
    String(na) === a.trim() &&
    String(nb) === b.trim()
  ) {
    return na - nb;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

export type FhirSkippedEntry = {
  index: number;
  resourceType?: string;
  reason: string;
};

export type FhirImportOptions = {
  maxEntries?: number;
  maxBytes?: number;
  fallbackDate?: Date;
};

export type FhirImportResult = {
  bundleType: string;
  labs: ImportedFhirLab[];
  skipped: FhirSkippedEntry[];
  totalEntries: number;
};

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function unitKey(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase().replace("μ", "µ");
}

function parseOptionalDate(value: unknown): Date | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = new Date(value.trim());
  return Number.isNaN(parsed.valueOf()) ? undefined : parsed;
}

function extractSourceCodings(codeObj: JsonObject): FhirSourceCoding[] {
  if (!Array.isArray(codeObj.coding)) return [];
  const result: FhirSourceCoding[] = [];
  for (const item of codeObj.coding) {
    if (!isPlainObject(item)) continue;
    const system = typeof item.system === "string" ? item.system.trim() : undefined;
    const code = typeof item.code === "string" ? item.code.trim() : undefined;
    const display = typeof item.display === "string" ? item.display.trim() : undefined;
    if (system || code || display) {
      result.push({
        ...(system ? { system } : {}),
        ...(code ? { code } : {}),
        ...(display ? { display } : {}),
      });
    }
  }
  return result;
}

function extractInterpretationFlag(observation: JsonObject): "normal" | "high" | "low" | undefined {
  if (!Array.isArray(observation.interpretation) || observation.interpretation.length === 0) {
    return undefined;
  }
  const first = observation.interpretation[0];
  if (!isPlainObject(first)) return undefined;

  if (Array.isArray(first.coding)) {
    for (const coding of first.coding) {
      if (!isPlainObject(coding)) continue;
      const code = typeof coding.code === "string" ? coding.code.trim().toUpperCase() : "";
      if (code === "H" || code === "HH" || code === "HU") return "high";
      if (code === "L" || code === "LL" || code === "LU") return "low";
      if (code === "N") return "normal";
    }
  }

  if (typeof first.text === "string") {
    const normalized = first.text.trim().toLowerCase();
    if (normalized === "high" || normalized === "h") return "high";
    if (normalized === "low" || normalized === "l") return "low";
    if (normalized === "normal" || normalized === "n") return "normal";
  }

  return undefined;
}

function resolveLabNameFromOrganizations(
  observation: JsonObject,
  organizations: Map<string, string>,
  reportPerformerName?: string,
): string | undefined {
  if (Array.isArray(observation.performer)) {
    for (const performer of observation.performer) {
      if (!isPlainObject(performer)) continue;
      if (typeof performer.reference === "string") {
        const orgName = organizations.get(performer.reference.trim());
        if (orgName) return orgName;
      }
      if (typeof performer.display === "string" && performer.display.trim()) {
        return performer.display.trim();
      }
    }
  }
  return reportPerformerName;
}

function resolveCodeMapping(
  printedName: string,
  codings: FhirSourceCoding[],
): {
  analyte: Analyte | null;
  loinc?: string;
  localCode?: string;
  unmappedExternalLoinc?: string;
  provenance: string;
  method: "exact_alias" | "none";
} {
  const loincCoding = codings.find(
    (entry) => entry.system?.toLowerCase() === LOINC_SYSTEM && Boolean(entry.code),
  );
  const localCoding = codings.find(
    (entry) => entry.system === LOCAL_ANALYTE_SYSTEM && Boolean(entry.code),
  );

  // 1. Reverse-map LOINC ONLY against the curated analyte table.
  if (loincCoding?.code) {
    const curated = getAnalyteByLoinc(loincCoding.code);
    if (curated && curated.loinc) {
      return {
        analyte: curated,
        loinc: curated.loinc,
        provenance: `Reverse-mapped curated LOINC ${curated.loinc} via curated_v1 row ${curated.localCode}.`,
        method: "exact_alias",
      };
    }

    // Unknown external LOINC: NEVER invent or silently remap to another analyte.
    const unmappedCode = unmappedAnalyteCode(`${LOINC_SYSTEM}|${loincCoding.code}|${printedName}`);
    return {
      analyte: null,
      localCode: unmappedCode,
      unmappedExternalLoinc: loincCoding.code,
      provenance: `External LOINC code (${loincCoding.code}) is not in the curated table; mapped to local code ${unmappedCode} with original coding preserved.`,
      method: "none",
    };
  }

  // 2. MediClarity local code system lookup.
  if (localCoding?.code) {
    const curatedByLocal = getAnalyteByLocalCode(localCoding.code);
    if (curatedByLocal) {
      return {
        analyte: curatedByLocal,
        loinc: curatedByLocal.loinc ?? undefined,
        localCode: curatedByLocal.loinc ? undefined : curatedByLocal.localCode,
        provenance: `Matched MediClarity local code ${curatedByLocal.localCode} in curated_v1.`,
        method: "exact_alias",
      };
    }
    const safeLocalCode = LOCAL_CODE_SHAPE.test(localCoding.code)
      ? localCoding.code
      : unmappedAnalyteCode(printedName);
    return {
      analyte: null,
      localCode: safeLocalCode,
      provenance: `Preserved MediClarity local code ${safeLocalCode}; no standard LOINC code claimed.`,
      method: "none",
    };
  }

  // 3. Any other non-LOINC or text-only Observation fails closed to local unmapped code.
  const fallbackLocal = unmappedAnalyteCode(printedName);
  return {
    analyte: null,
    localCode: fallbackLocal,
    provenance: `No curated LOINC coding provided; assigned local code ${fallbackLocal} with original codings preserved.`,
    method: "none",
  };
}

/**
 * Import a FHIR R4 `Bundle` JSON string or object into MediClarity `NormalizedLab` entries.
 */
export function importFhirBundle(
  input: unknown,
  options: FhirImportOptions = {},
): FhirImportResult {
  const maxEntries = Math.min(
    Math.max(1, options.maxEntries ?? FHIR_IMPORT_MAX_ENTRIES),
    FHIR_IMPORT_MAX_ENTRIES,
  );
  const maxBytes = options.maxBytes ?? FHIR_IMPORT_MAX_BYTES;
  const fallbackDate = options.fallbackDate ?? new Date();

  let payload: unknown = input;
  if (typeof input === "string") {
    if (Buffer.byteLength(input, "utf8") > maxBytes) {
      throw new FhirImportError(
        "PAYLOAD_TOO_LARGE",
        `FHIR Bundle payload exceeds max size of ${maxBytes} bytes`,
      );
    }
    try {
      payload = JSON.parse(input);
    } catch {
      throw new FhirImportError("INVALID_JSON", "FHIR Bundle payload is not valid JSON");
    }
  }

  if (!isPlainObject(payload)) {
    throw new FhirImportError("INVALID_BUNDLE", "FHIR payload must be a JSON object");
  }
  if (payload.resourceType !== "Bundle") {
    throw new FhirImportError("INVALID_BUNDLE", "FHIR payload resourceType must be Bundle");
  }
  if (typeof payload.type !== "string" || !payload.type.trim()) {
    throw new FhirImportError("INVALID_BUNDLE", "FHIR Bundle.type must be a non-empty string");
  }
  if (!Array.isArray(payload.entry)) {
    throw new FhirImportError("INVALID_BUNDLE", "FHIR Bundle.entry must be an array");
  }
  if (payload.entry.length > maxEntries) {
    throw new FhirImportError(
      "TOO_MANY_ENTRIES",
      `FHIR Bundle contains ${payload.entry.length} entries, exceeding limit of ${maxEntries}`,
    );
  }

  const bundleTimestamp = parseOptionalDate(payload.timestamp);

  // Pre-pass: index Organizations and DiagnosticReport metadata for performer/date lookup.
  const organizations = new Map<string, string>();
  let reportEffectiveDate: Date | undefined;
  let reportPerformerRef: string | undefined;

  for (let i = 0; i < payload.entry.length; i += 1) {
    const entry = payload.entry[i];
    if (!isPlainObject(entry) || !isPlainObject(entry.resource)) {
      throw new FhirImportError(
        "MALFORMED_ENTRY",
        `Bundle entry at index ${i} must be an object with a resource object`,
      );
    }
    const resource = entry.resource;
    const resourceType = resource.resourceType;
    if (typeof resourceType !== "string" || !resourceType.trim()) {
      throw new FhirImportError(
        "MALFORMED_ENTRY",
        `Bundle entry at index ${i} is missing resource.resourceType`,
      );
    }

    if (
      resourceType === "Organization" &&
      typeof resource.name === "string" &&
      resource.name.trim()
    ) {
      const orgName = resource.name.trim();
      if (typeof entry.fullUrl === "string" && entry.fullUrl.trim()) {
        organizations.set(entry.fullUrl.trim(), orgName);
      }
      if (typeof resource.id === "string" && resource.id.trim()) {
        organizations.set(`Organization/${resource.id.trim()}`, orgName);
      }
    }

    if (resourceType === "DiagnosticReport") {
      reportEffectiveDate ??= parseOptionalDate(resource.effectiveDateTime);
      if (Array.isArray(resource.performer) && resource.performer.length > 0) {
        const firstPerf = resource.performer[0];
        if (isPlainObject(firstPerf) && typeof firstPerf.reference === "string") {
          reportPerformerRef ??= firstPerf.reference.trim();
        }
      }
    }
  }

  const reportPerformerName = reportPerformerRef
    ? organizations.get(reportPerformerRef)
    : undefined;
  const labs: ImportedFhirLab[] = [];
  const labEntryIndexes: number[] = [];
  const skipped: FhirSkippedEntry[] = [];

  for (let i = 0; i < payload.entry.length; i += 1) {
    const entry = payload.entry[i] as JsonObject;
    const resource = entry.resource as JsonObject;
    const resourceType = resource.resourceType as string;

    if (resourceType !== "Observation") {
      skipped.push({ index: i, resourceType, reason: "non_observation_resource" });
      continue;
    }

    const status = typeof resource.status === "string" ? resource.status.trim() : "";
    if (status === "entered-in-error" || status === "cancelled") {
      skipped.push({ index: i, resourceType, reason: `status_${status}` });
      continue;
    }

    if (!isPlainObject(resource.code)) {
      throw new FhirImportError(
        "MALFORMED_OBSERVATION",
        `Observation at entry[${i}] is missing code object`,
      );
    }

    const sourceCodings = extractSourceCodings(resource.code);
    const codeText = typeof resource.code.text === "string" ? resource.code.text.trim() : undefined;
    const firstDisplay = sourceCodings.find((c) => Boolean(c.display))?.display;
    const firstCode = sourceCodings.find((c) => Boolean(c.code))?.code;
    const printedName = codeText || firstDisplay || firstCode;

    if (!printedName) {
      throw new FhirImportError(
        "MALFORMED_OBSERVATION",
        `Observation at entry[${i}] code has neither text nor coding`,
      );
    }

    if (!isPlainObject(resource.valueQuantity)) {
      skipped.push({ index: i, resourceType, reason: "missing_value_quantity" });
      continue;
    }

    const rawVal = resource.valueQuantity.value;
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
      throw new FhirImportError(
        "MALFORMED_OBSERVATION",
        `Observation at entry[${i}] valueQuantity.value must be a finite number`,
      );
    }

    const qtyUnit =
      typeof resource.valueQuantity.unit === "string" && resource.valueQuantity.unit.trim()
        ? resource.valueQuantity.unit.trim()
        : undefined;
    const qtyCode =
      typeof resource.valueQuantity.code === "string" && resource.valueQuantity.code.trim()
        ? resource.valueQuantity.code.trim()
        : undefined;
    const qtySystem =
      typeof resource.valueQuantity.system === "string"
        ? resource.valueQuantity.system.trim()
        : undefined;

    const unit = qtyUnit ?? qtyCode;
    const ucumUnit =
      (qtySystem === UCUM_SYSTEM && qtyCode ? toUcumUnit(qtyCode) : null) ??
      toUcumUnit(unit) ??
      undefined;

    // Reference range: ONLY "lab_provided" when Observation.referenceRange actually provides bounds or text.
    let refMin: number | undefined;
    let refMax: number | undefined;
    let refText: string | undefined;
    let hasProvidedRange = false;
    let rangeUnitMismatch = false;

    const valueUnitKey = unitKey(qtyCode ?? qtyUnit ?? "");
    const boundMatchesValueUnit = (bound: unknown): boolean => {
      if (!isPlainObject(bound)) return true;
      const bUnit =
        typeof bound.code === "string" && bound.code.trim()
          ? bound.code.trim()
          : typeof bound.unit === "string" && bound.unit.trim()
            ? bound.unit.trim()
            : "";
      if (!bUnit || !valueUnitKey) return true;
      return unitKey(bUnit) === valueUnitKey;
    };

    if (Array.isArray(resource.referenceRange) && resource.referenceRange.length > 0) {
      const range0 = resource.referenceRange[0];
      if (!isPlainObject(range0)) {
        throw new FhirImportError(
          "MALFORMED_OBSERVATION",
          `Observation at entry[${i}] referenceRange[0] must be an object`,
        );
      }

      if (isPlainObject(range0.low) && range0.low.value !== undefined) {
        if (typeof range0.low.value !== "number" || !Number.isFinite(range0.low.value)) {
          throw new FhirImportError(
            "MALFORMED_OBSERVATION",
            `Observation at entry[${i}] referenceRange[0].low.value must be a finite number`,
          );
        }
        if (!boundMatchesValueUnit(range0.low)) rangeUnitMismatch = true;
        refMin = range0.low.value;
      }
      if (isPlainObject(range0.high) && range0.high.value !== undefined) {
        if (typeof range0.high.value !== "number" || !Number.isFinite(range0.high.value)) {
          throw new FhirImportError(
            "MALFORMED_OBSERVATION",
            `Observation at entry[${i}] referenceRange[0].high.value must be a finite number`,
          );
        }
        if (!boundMatchesValueUnit(range0.high)) rangeUnitMismatch = true;
        refMax = range0.high.value;
      }
      if (typeof range0.text === "string" && range0.text.trim()) {
        refText = range0.text.trim();
        if (refMin === undefined && refMax === undefined) {
          const parsed = parsePrintedRange(refText);
          if (parsed.min !== undefined) refMin = parsed.min;
          if (parsed.max !== undefined) refMax = parsed.max;
        }
      }

      if (refMin !== undefined && refMax !== undefined && refMin > refMax) {
        const swap = refMin;
        refMin = refMax;
        refMax = swap;
      }

      hasProvidedRange = refMin !== undefined || refMax !== undefined || Boolean(refText);
    }

    const referenceRangeSource: NormalizedLab["referenceRangeSource"] = hasProvidedRange
      ? "lab_provided"
      : "not_provided";

    // N2: Flag strictly from matching-unit Observation.referenceRange; mismatched/missing => "unknown".
    const flag: NormalizedLab["flag"] =
      !hasProvidedRange || rangeUnitMismatch
        ? "unknown"
        : refMin !== undefined && rawVal < refMin
          ? "low"
          : refMax !== undefined && rawVal > refMax
            ? "high"
            : refMin !== undefined || refMax !== undefined
              ? "normal"
              : "unknown";

    const flagAsPrinted = extractInterpretationFlag(resource);
    const flagDiscrepancy =
      flagAsPrinted !== undefined && flag !== "unknown" && flagAsPrinted !== flag;

    const codeMapping = resolveCodeMapping(printedName, sourceCodings);
    const analyte = codeMapping.analyte;

    let canonicalValue: number | undefined;
    if (analyte) {
      if (ucumUnit && ucumUnit === analyte.ucumUnit) {
        canonicalValue = rawVal;
      } else if (unit) {
        const conversion = analyte.conversions.find(
          (conversionEntry: { from: string; factor: number }) =>
            unitKey(conversionEntry.from) === unitKey(unit),
        );
        if (conversion) {
          canonicalValue = Number((rawVal * conversion.factor).toPrecision(8));
        }
      }
    }

    const date =
      parseOptionalDate(resource.effectiveDateTime) ??
      reportEffectiveDate ??
      bundleTimestamp ??
      fallbackDate;

    const sourceLab = resolveLabNameFromOrganizations(resource, organizations, reportPerformerName);

    const sourceResourceId =
      typeof entry.fullUrl === "string" && entry.fullUrl.trim()
        ? entry.fullUrl.trim()
        : typeof resource.id === "string" && resource.id.trim()
          ? resource.id.trim()
          : undefined;

    const meta = isPlainObject(resource.meta) ? resource.meta : {};
    const rawRevision = meta.versionId;
    const sourceRevision =
      typeof rawRevision === "string" && rawRevision.trim()
        ? rawRevision.trim()
        : typeof rawRevision === "number" && Number.isFinite(rawRevision)
          ? String(rawRevision)
          : "1";
    const identityCode =
      codeMapping.loinc ?? codeMapping.localCode ?? printedName.trim().toLowerCase();
    const sourceIdentity = sourceResourceId
      ? `res:${sourceResourceId}`
      : `key:${identityCode}|${date.toISOString()}|${rawVal}|${unit ?? ""}`;

    const labRecord: ImportedFhirLab = {
      test: printedName,
      canonicalName: analyte?.canonicalName ?? printedName,
      value: rawVal,
      ...(unit ? { unit } : {}),
      ...(ucumUnit ? { ucumUnit } : {}),
      ...(canonicalValue !== undefined ? { canonicalValue } : {}),
      ...(refMin !== undefined ? { refMin } : {}),
      ...(refMax !== undefined ? { refMax } : {}),
      ...(refText ? { refText } : {}),
      flag,
      ...(flagAsPrinted ? { flagAsPrinted } : {}),
      ...(flagDiscrepancy ? { flagDiscrepancy } : {}),
      date,
      source: "fhir",
      ...(sourceLab ? { sourceLab } : {}),
      ...(codeMapping.loinc ? { loinc: codeMapping.loinc, loincReview: tableReviewState() } : {}),
      ...(codeMapping.localCode ? { localCode: codeMapping.localCode } : {}),
      codingProvenance: codeMapping.provenance,
      original: {
        test: printedName,
        value: rawVal,
        ...(unit ? { unit } : {}),
        ...(refMin !== undefined ? { refMin } : {}),
        ...(refMax !== undefined ? { refMax } : {}),
      },
      referenceRangeSource,
      normalization: {
        version: NORMALIZATION_VERSION,
        aliasMatched: Boolean(analyte),
        unitConverted: false,
        loincMapping: codeMapping.loinc ? "curated_v1" : "none",
        mappingMethod: codeMapping.method,
      },
      sourceCodings,
      ...(codeMapping.unmappedExternalLoinc
        ? { unmappedExternalLoinc: codeMapping.unmappedExternalLoinc }
        : {}),
      ...(sourceResourceId ? { sourceResourceId } : {}),
      sourceIdentity,
      sourceRevision,
    };

    labs.push(labRecord);
    labEntryIndexes.push(i);
  }

  // F12 dedupe by source identity + revision: within one bundle, the
  // highest revision of each identity wins; identical revisions keep
  // the first occurrence. Distinct identities (incl. computed keys
  // with different instants) are never merged.
  const bestByIdentity = new Map<string, number>();
  labs.forEach((lab, idx) => {
    const current = bestByIdentity.get(lab.sourceIdentity);
    if (current === undefined) {
      bestByIdentity.set(lab.sourceIdentity, idx);
      return;
    }
    if (compareSourceRevision(lab.sourceRevision, labs[current].sourceRevision) > 0) {
      bestByIdentity.set(lab.sourceIdentity, idx);
    }
  });
  const dedupedLabs: ImportedFhirLab[] = [];
  labs.forEach((lab, idx) => {
    if (bestByIdentity.get(lab.sourceIdentity) === idx) {
      dedupedLabs.push(lab);
      return;
    }
    const winner = labs[bestByIdentity.get(lab.sourceIdentity) as number];
    skipped.push({
      index: labEntryIndexes[idx],
      resourceType: "Observation",
      reason:
        winner.sourceRevision === lab.sourceRevision
          ? "duplicate_source_identity"
          : "superseded_revision",
    });
  });
  skipped.sort((a, b) => a.index - b.index);

  return {
    bundleType: payload.type,
    labs: dedupedLabs,
    skipped,
    totalEntries: payload.entry.length,
  };
}
