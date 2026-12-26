// P8 T8.1 — Pure TypeScript FHIR R4 Bundle builder & reference validator.
//
// Builds self-contained FHIR R4 Bundles (`type: "collection" | "document"`)
// containing optional Patient (omitted for Lab API calls using opaque
// `subject.identifier`), optional Organization, optional Specimen,
// DiagnosticReport, and Observation resources per NormalizedLab.
//
// Safety invariants enforced here:
// - Fail-closed LOINC (N3): delegates to `labToFhirObservation` /
//   `isCuratedCodeFor` so only curated LOINC codes leave as `http://loinc.org`;
//   everything else uses `LOCAL_ANALYTE_SYSTEM` + `code.text` = printed name.
// - No invented reference ranges (N2): `referenceRange` and `interpretation`
//   (HL7 v3 H/L/N) are emitted ONLY when `referenceRangeSource === "lab_provided"`.
// - No PHI in error messages: validation issues report resource paths and
//   structural references only.

import crypto from "node:crypto";

import { unmappedAnalyteCode } from "../analyte-mapper.ts";
import {
  LOCAL_ANALYTE_SYSTEM,
  MAPPING_PROVENANCE_EXTENSION,
  labToFhirObservation,
} from "../fhir.ts";
import type { NormalizedLab } from "../labs.ts";

export const FHIR_PATIENT_REF_SYSTEM = "https://mediclarity.app/identifier/patient-ref";
export const FHIR_BUNDLE_ID_SYSTEM = "https://mediclarity.app/identifier/bundle";
export const FHIR_V2_0074_SYSTEM = "http://terminology.hl7.org/CodeSystem/v2-0074";
export const FHIR_OBSERVATION_INTERPRETATION_SYSTEM =
  "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";

export type FhirCoding = {
  system?: string;
  code?: string;
  display?: string;
};

export type FhirCodeableConcept = {
  coding?: FhirCoding[];
  text?: string;
};

export type FhirIdentifier = {
  system?: string;
  value: string;
};

export type FhirReference = {
  reference?: string;
  identifier?: FhirIdentifier;
  display?: string;
};

export type FhirQuantity = {
  value?: number;
  unit?: string;
  system?: string;
  code?: string;
};

export type FhirExtension = {
  url: string;
  valueString?: string;
  extension?: FhirExtension[];
};

export type FhirAnnotation = {
  text: string;
};

export type FhirAttachment = {
  contentType: string;
  url?: string;
  data?: string;
  title?: string;
};

export type FhirMeta = {
  profile?: string[];
};

export type FhirPatient = {
  resourceType: "Patient";
  id: string;
  meta?: FhirMeta;
  identifier?: FhirIdentifier[];
  name?: Array<{ text: string }>;
  gender?: "male" | "female" | "other" | "unknown";
  birthDate?: string;
};

export type FhirOrganization = {
  resourceType: "Organization";
  id: string;
  meta?: FhirMeta;
  identifier?: FhirIdentifier[];
  name: string;
};

export type FhirSpecimen = {
  resourceType: "Specimen";
  id: string;
  meta?: FhirMeta;
  identifier?: FhirIdentifier[];
  type?: FhirCodeableConcept;
  subject?: FhirReference;
  collection?: {
    collectedDateTime?: string;
  };
};

export type FhirObservationReferenceRange = {
  low?: FhirQuantity;
  high?: FhirQuantity;
  text?: string;
};

export type FhirObservation = {
  resourceType: "Observation";
  id?: string;
  meta?: FhirMeta;
  identifier?: FhirIdentifier[];
  status:
    | "registered"
    | "preliminary"
    | "final"
    | "amended"
    | "corrected"
    | "cancelled"
    | "entered-in-error"
    | "unknown";
  category?: FhirCodeableConcept[];
  code: FhirCodeableConcept;
  subject?: FhirReference;
  effectiveDateTime?: string;
  performer?: FhirReference[];
  specimen?: FhirReference[];
  valueQuantity?: FhirQuantity;
  interpretation?: FhirCodeableConcept[];
  referenceRange?: FhirObservationReferenceRange[];
  note?: FhirAnnotation[];
  extension?: FhirExtension[];
};

export type FhirDiagnosticReport = {
  resourceType: "DiagnosticReport";
  id: string;
  meta?: FhirMeta;
  status:
    | "registered"
    | "partial"
    | "preliminary"
    | "final"
    | "amended"
    | "corrected"
    | "appended"
    | "cancelled"
    | "entered-in-error"
    | "unknown";
  category?: FhirCodeableConcept[];
  code: FhirCodeableConcept;
  subject?: FhirReference;
  effectiveDateTime?: string;
  issued?: string;
  performer?: FhirReference[];
  specimen?: FhirReference[];
  result?: FhirReference[];
  presentedForm?: FhirAttachment[];
};

export type FhirResource =
  | FhirPatient
  | FhirOrganization
  | FhirSpecimen
  | FhirObservation
  | FhirDiagnosticReport;

export type FhirBundleRequest = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
};

export type FhirBundleEntry<T extends FhirResource = FhirResource> = {
  fullUrl: string;
  resource: T;
  request?: FhirBundleRequest;
};

export type FhirBundle = {
  resourceType: "Bundle";
  id: string;
  identifier?: FhirIdentifier;
  type: "collection" | "document" | "transaction";
  timestamp: string;
  entry: FhirBundleEntry[];
};

export type BuildFhirBundleInput = {
  labs: NormalizedLab[];
  type?: "collection" | "document";
  /** Optional minimal Patient resource. Omitted when `omitPatientResource` is true. */
  patient?: {
    id?: string;
    identifier?: string;
    identifierSystem?: string;
    name?: string;
    gender?: "male" | "female" | "other" | "unknown";
    birthDate?: string;
  };
  /** Opaque patient reference used via `subject.identifier` when Patient is omitted. */
  patientRef?: string;
  patientRefSystem?: string;
  omitPatientResource?: boolean;
  /** Lab performer organization (inferred from `labs[0].sourceLab` when omitted). */
  organization?: {
    name?: string;
    identifier?: string;
    identifierSystem?: string;
  };
  /** Specimen metadata when known. */
  specimen?: {
    type?: string;
    snomedCode?: string;
    collectedDateTime?: Date | string;
    identifier?: string;
  };
  report?: {
    title?: string;
    effectiveDateTime?: Date | string;
    issued?: Date | string;
    status?: FhirDiagnosticReport["status"];
    presentedForm?: FhirAttachment[];
  };
  timestamp?: Date | string;
};

export type BrokenReference = {
  path: string;
  reference: string;
  reason: string;
};

export type BundleReferenceValidationResult = {
  valid: boolean;
  errors: string[];
  duplicateFullUrls: string[];
  brokenReferences: BrokenReference[];
  resolvedReferences: number;
};

function toIsoDate(value: Date | string | undefined, fallback: Date): string {
  if (!value) return fallback.toISOString();
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.valueOf()) ? fallback.toISOString() : parsed.toISOString();
}

function toValidDate(value: Date | string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.valueOf()) ? fallback : parsed;
}

function buildInterpretation(flag: NormalizedLab["flag"]): FhirCodeableConcept | null {
  if (flag === "high") {
    return {
      coding: [
        {
          system: FHIR_OBSERVATION_INTERPRETATION_SYSTEM,
          code: "H",
          display: "High",
        },
      ],
      text: "high",
    };
  }
  if (flag === "low") {
    return {
      coding: [
        {
          system: FHIR_OBSERVATION_INTERPRETATION_SYSTEM,
          code: "L",
          display: "Low",
        },
      ],
      text: "low",
    };
  }
  if (flag === "normal") {
    return {
      coding: [
        {
          system: FHIR_OBSERVATION_INTERPRETATION_SYSTEM,
          code: "N",
          display: "Normal",
        },
      ],
      text: "normal",
    };
  }
  return null;
}

function toBundleObservation(
  lab: NormalizedLab,
  obsId: string,
  subjectRef: FhirReference | undefined,
  orgRef: FhirReference | undefined,
  specimenRef: FhirReference | undefined,
  fallbackDate: Date,
): FhirObservation {
  const safeLab: NormalizedLab = {
    ...lab,
    date: toValidDate(lab.date, fallbackDate),
  };
  const base = labToFhirObservation(safeLab);

  // Enforce local code system whenever no curated LOINC was validated by labToFhirObservation.
  const hasCuratedLoinc = Boolean(
    base.code?.coding?.some((c) => c.system === "http://loinc.org" && c.code),
  );
  const fallbackLocalCode = !hasCuratedLoinc
    ? (lab.localCode ?? unmappedAnalyteCode(lab.test))
    : undefined;

  const code: FhirCodeableConcept = hasCuratedLoinc
    ? base.code
    : {
        coding: [
          {
            system: LOCAL_ANALYTE_SYSTEM,
            code: fallbackLocalCode,
            display: lab.test,
          },
        ],
        text: lab.test,
      };

  const identifier =
    base.identifier ??
    (fallbackLocalCode
      ? [
          {
            system: "https://mediclarity.app/identifier/analyte-local-code",
            value: fallbackLocalCode,
          },
        ]
      : undefined);

  // N2: referenceRange and interpretation ONLY when derived from a lab-provided range.
  const isLabProvidedRange = lab.referenceRangeSource === "lab_provided";
  const hasNumericRange = isLabProvidedRange && (lab.refMin != null || lab.refMax != null);
  const trimmedRefText = isLabProvidedRange ? lab.refText?.trim() || undefined : undefined;
  const rangeUnit = lab.ucumUnit ?? lab.unit;

  const referenceRange: FhirObservationReferenceRange[] | undefined =
    hasNumericRange || trimmedRefText
      ? [
          {
            ...(lab.refMin != null
              ? { low: { value: lab.refMin, ...(rangeUnit ? { unit: rangeUnit } : {}) } }
              : {}),
            ...(lab.refMax != null
              ? { high: { value: lab.refMax, ...(rangeUnit ? { unit: rangeUnit } : {}) } }
              : {}),
            ...(trimmedRefText ? { text: trimmedRefText } : {}),
          },
        ]
      : undefined;

  const interpretationConcept = isLabProvidedRange ? buildInterpretation(lab.flag) : null;
  const interpretation = interpretationConcept ? [interpretationConcept] : undefined;

  const notes: FhirAnnotation[] = [...(base.note ?? [])];
  if (!hasCuratedLoinc && !lab.localCode && fallbackLocalCode) {
    notes.push({
      text: `No standard code is claimed for this analyte; assigned local code ${fallbackLocalCode}.`,
    });
  }

  return {
    resourceType: "Observation",
    id: obsId,
    meta: { profile: ["http://hl7.org/fhir/StructureDefinition/Observation"] },
    ...(identifier ? { identifier } : {}),
    status: "final",
    category: base.category,
    code,
    ...(subjectRef ? { subject: { ...subjectRef } } : {}),
    effectiveDateTime: base.effectiveDateTime,
    ...(orgRef ? { performer: [{ ...orgRef }] } : {}),
    ...(specimenRef ? { specimen: [{ ...specimenRef }] } : {}),
    valueQuantity: base.valueQuantity,
    ...(referenceRange ? { referenceRange } : {}),
    ...(interpretation ? { interpretation } : {}),
    ...(notes.length > 0 ? { note: notes } : {}),
    ...(base.extension ? { extension: base.extension } : {}),
  };
}

/**
 * Build a FHIR R4 Bundle (`collection` or `document`) from normalized lab results.
 */
export function buildFhirBundle(input: BuildFhirBundleInput): FhirBundle {
  const now = toValidDate(input.timestamp, new Date());
  const bundleType = input.type ?? "collection";
  const bundleId = crypto.randomUUID();
  const entries: FhirBundleEntry[] = [];

  // 1. Patient or opaque subject.identifier (for Lab API calls).
  let subjectRef: FhirReference | undefined;
  const shouldIncludePatient = Boolean(input.patient) && !input.omitPatientResource;

  if (shouldIncludePatient && input.patient) {
    const patientUuid = crypto.randomUUID();
    const patientResource: FhirPatient = {
      resourceType: "Patient",
      id: patientUuid,
      meta: { profile: ["http://hl7.org/fhir/StructureDefinition/Patient"] },
      ...(input.patient.identifier
        ? {
            identifier: [
              {
                system: input.patient.identifierSystem ?? FHIR_PATIENT_REF_SYSTEM,
                value: input.patient.identifier,
              },
            ],
          }
        : {}),
      ...(input.patient.name?.trim() ? { name: [{ text: input.patient.name.trim() }] } : {}),
      ...(input.patient.gender ? { gender: input.patient.gender } : {}),
      ...(input.patient.birthDate ? { birthDate: input.patient.birthDate } : {}),
    };
    entries.push({ fullUrl: `urn:uuid:${patientUuid}`, resource: patientResource });
    subjectRef = { reference: `urn:uuid:${patientUuid}` };
  } else {
    const opaqueRef =
      input.patientRef?.trim() || input.patient?.identifier?.trim() || input.patient?.id?.trim();
    if (opaqueRef) {
      subjectRef = {
        identifier: {
          system:
            input.patientRefSystem ?? input.patient?.identifierSystem ?? FHIR_PATIENT_REF_SYSTEM,
          value: opaqueRef,
        },
      };
    }
  }

  // 2. Organization (lab performer if known).
  let orgRef: FhirReference | undefined;
  const orgName =
    input.organization?.name?.trim() ||
    input.labs.find((lab) => lab.sourceLab?.trim())?.sourceLab?.trim();
  if (orgName || input.organization?.identifier) {
    const orgUuid = crypto.randomUUID();
    const orgResource: FhirOrganization = {
      resourceType: "Organization",
      id: orgUuid,
      meta: { profile: ["http://hl7.org/fhir/StructureDefinition/Organization"] },
      ...(input.organization?.identifier
        ? {
            identifier: [
              {
                ...(input.organization.identifierSystem
                  ? { system: input.organization.identifierSystem }
                  : {}),
                value: input.organization.identifier,
              },
            ],
          }
        : {}),
      name: orgName || "Laboratory Organization",
    };
    entries.push({ fullUrl: `urn:uuid:${orgUuid}`, resource: orgResource });
    orgRef = { reference: `urn:uuid:${orgUuid}` };
  }

  // 3. Specimen (if known).
  let specimenRef: FhirReference | undefined;
  if (
    input.specimen &&
    (input.specimen.type || input.specimen.collectedDateTime || input.specimen.identifier)
  ) {
    const specimenUuid = crypto.randomUUID();
    const specimenResource: FhirSpecimen = {
      resourceType: "Specimen",
      id: specimenUuid,
      meta: { profile: ["http://hl7.org/fhir/StructureDefinition/Specimen"] },
      ...(input.specimen.identifier
        ? { identifier: [{ value: input.specimen.identifier }] }
        : {}),
      ...(input.specimen.type
        ? {
            type: {
              ...(input.specimen.snomedCode
                ? {
                    coding: [
                      {
                        system: "http://snomed.info/sct",
                        code: input.specimen.snomedCode,
                        display: input.specimen.type,
                      },
                    ],
                  }
                : {}),
              text: input.specimen.type,
            },
          }
        : {}),
      ...(subjectRef ? { subject: { ...subjectRef } } : {}),
      ...(input.specimen.collectedDateTime
        ? {
            collection: {
              collectedDateTime: toIsoDate(input.specimen.collectedDateTime, now),
            },
          }
        : {}),
    };
    entries.push({ fullUrl: `urn:uuid:${specimenUuid}`, resource: specimenResource });
    specimenRef = { reference: `urn:uuid:${specimenUuid}` };
  }

  // 4. Observations per lab result.
  const observationEntries: Array<FhirBundleEntry<FhirObservation>> = input.labs.map((lab) => {
    const obsUuid = crypto.randomUUID();
    const observation = toBundleObservation(lab, obsUuid, subjectRef, orgRef, specimenRef, now);
    return {
      fullUrl: `urn:uuid:${obsUuid}`,
      resource: observation,
    };
  });

  // 5. DiagnosticReport linking performer, specimen, and result Observations.
  const reportUuid = crypto.randomUUID();
  const effectiveDateTime = input.report?.effectiveDateTime
    ? toIsoDate(input.report.effectiveDateTime, now)
    : input.labs.length > 0
      ? toIsoDate(input.labs[0].date, now)
      : now.toISOString();
  const issued = toIsoDate(input.report?.issued, now);

  const diagnosticReport: FhirDiagnosticReport = {
    resourceType: "DiagnosticReport",
    id: reportUuid,
    meta: { profile: ["http://hl7.org/fhir/StructureDefinition/DiagnosticReport"] },
    status: input.report?.status ?? "final",
    category: [
      {
        coding: [
          {
            system: FHIR_V2_0074_SYSTEM,
            code: "LAB",
            display: "Laboratory",
          },
        ],
      },
    ],
    code: {
      text: input.report?.title?.trim() || "Laboratory Report",
    },
    ...(subjectRef ? { subject: { ...subjectRef } } : {}),
    effectiveDateTime,
    issued,
    ...(orgRef ? { performer: [{ ...orgRef }] } : {}),
    ...(specimenRef ? { specimen: [{ ...specimenRef }] } : {}),
    ...(observationEntries.length > 0
      ? { result: observationEntries.map((entry) => ({ reference: entry.fullUrl })) }
      : {}),
    ...(input.report?.presentedForm?.length
      ? { presentedForm: input.report.presentedForm }
      : {}),
  };

  entries.push({ fullUrl: `urn:uuid:${reportUuid}`, resource: diagnosticReport });
  entries.push(...observationEntries);

  return {
    resourceType: "Bundle",
    id: bundleId,
    identifier: { system: FHIR_BUNDLE_ID_SYSTEM, value: bundleId },
    type: bundleType,
    timestamp: now.toISOString(),
    entry: entries,
  };
}

const RESOURCE_TYPE_ID_RE = /^[A-Z][A-Za-z]+\/[^/\s]+$/;

function isInternalReference(reference: string): boolean {
  if (!reference.trim()) return true;
  if (reference.startsWith("urn:") || reference.startsWith("#")) return true;
  if (RESOURCE_TYPE_ID_RE.test(reference)) return true;
  return false;
}

/**
 * Verify every internal reference (`urn:uuid:...`, `ResourceType/id`, `#contained`)
 * resolves to an entry in the Bundle and detect duplicate `fullUrl`s or broken links.
 */
export function validateBundleReferences(bundle: unknown): BundleReferenceValidationResult {
  const errors: string[] = [];
  const duplicateFullUrls: string[] = [];
  const brokenReferences: BrokenReference[] = [];
  let resolvedReferences = 0;

  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    return {
      valid: false,
      errors: ["Bundle must be an object"],
      duplicateFullUrls,
      brokenReferences,
      resolvedReferences,
    };
  }

  const record = bundle as Record<string, unknown>;
  if (record.resourceType !== "Bundle") {
    errors.push("resourceType must be Bundle");
  }
  if (!Array.isArray(record.entry)) {
    errors.push("Bundle.entry must be an array");
    return {
      valid: false,
      errors,
      duplicateFullUrls,
      brokenReferences,
      resolvedReferences,
    };
  }

  const seenFullUrls = new Set<string>();
  const knownTargets = new Set<string>();

  for (let index = 0; index < record.entry.length; index += 1) {
    const entry = record.entry[index] as Record<string, unknown> | undefined;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`entry[${index}] must be an object`);
      continue;
    }

    const fullUrl = typeof entry.fullUrl === "string" ? entry.fullUrl.trim() : "";
    if (fullUrl) {
      if (seenFullUrls.has(fullUrl)) {
        duplicateFullUrls.push(fullUrl);
        errors.push(`Duplicate fullUrl at entry[${index}]: ${fullUrl}`);
      } else {
        seenFullUrls.add(fullUrl);
        knownTargets.add(fullUrl);
      }
    }

    const resource = entry.resource as Record<string, unknown> | undefined;
    if (resource && typeof resource === "object" && !Array.isArray(resource)) {
      const resourceType =
        typeof resource.resourceType === "string" ? resource.resourceType.trim() : "";
      const id = typeof resource.id === "string" ? resource.id.trim() : "";
      if (resourceType && id) {
        knownTargets.add(`${resourceType}/${id}`);
      }
    }
  }

  const collectContained = (resource: Record<string, unknown>): Set<string> => {
    const containedIds = new Set<string>();
    if (Array.isArray(resource.contained)) {
      for (const item of resource.contained) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const id = (item as Record<string, unknown>).id;
          if (typeof id === "string" && id.trim()) {
            containedIds.add(`#${id.trim()}`);
          }
        }
      }
    }
    return containedIds;
  };

  const walkReferences = (
    node: unknown,
    path: string,
    containedIds: Set<string>,
    ancestors: Set<object>,
    depth: number,
  ): void => {
    if (depth > 32 || !node || typeof node !== "object") return;
    if (ancestors.has(node)) return;
    ancestors.add(node);

    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          walkReferences(node[i], `${path}[${i}]`, containedIds, ancestors, depth + 1);
        }
        return;
      }

      const obj = node as Record<string, unknown>;
      if ("reference" in obj && obj.reference !== undefined) {
        if (typeof obj.reference !== "string" || !obj.reference.trim()) {
          const refStr = String(obj.reference ?? "");
          brokenReferences.push({
            path: `${path}.reference`,
            reference: refStr,
            reason: "Reference must be a non-empty string",
          });
          errors.push(`Broken reference at ${path}.reference: empty or non-string`);
        } else {
          const ref = obj.reference.trim();
          if (ref.startsWith("#")) {
            if (containedIds.has(ref)) {
              resolvedReferences += 1;
            } else {
              brokenReferences.push({
                path: `${path}.reference`,
                reference: ref,
                reason: "Contained resource reference not found",
              });
              errors.push(`Broken contained reference at ${path}.reference: ${ref}`);
            }
          } else if (knownTargets.has(ref)) {
            resolvedReferences += 1;
          } else if (isInternalReference(ref)) {
            brokenReferences.push({
              path: `${path}.reference`,
              reference: ref,
              reason: "Internal reference target does not exist in Bundle",
            });
            errors.push(`Broken internal reference at ${path}.reference: ${ref}`);
          }
        }
      }

      for (const [key, value] of Object.entries(obj)) {
        if (key === "reference") continue;
        walkReferences(value, `${path}.${key}`, containedIds, ancestors, depth + 1);
      }
    } finally {
      ancestors.delete(node);
    }
  };

  for (let index = 0; index < record.entry.length; index += 1) {
    const entry = record.entry[index] as Record<string, unknown> | undefined;
    const resource = entry?.resource;
    if (resource && typeof resource === "object" && !Array.isArray(resource)) {
      const contained = collectContained(resource as Record<string, unknown>);
      walkReferences(resource, `entry[${index}].resource`, contained, new Set<object>(), 0);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    duplicateFullUrls,
    brokenReferences,
    resolvedReferences,
  };
}

export { MAPPING_PROVENANCE_EXTENSION };
