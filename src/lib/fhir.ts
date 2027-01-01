import type { NormalizedLab } from "@/lib/labs";
// Relative with an explicit extension: this module is imported directly by the
// node test runner (tests/platform-safety.test.mjs), which has no `@/` alias.
import { isCuratedCodeFor, mappingProvenance } from "./loinc.ts";

/** Code system for analytes that have no standard LOINC code. */
export const LOCAL_ANALYTE_SYSTEM = "https://mediclarity.app/fhir/CodeSystem/local-analyte";
/** Extension carrying the mapping's version and method next to an emitted LOINC. */
export const MAPPING_PROVENANCE_EXTENSION =
  "https://mediclarity.app/fhir/StructureDefinition/loinc-mapping";
/**
 * F12 audit: marks an Observation whose value was corrected by the
 * patient after receipt. FHIR `amended`/`corrected` statuses describe
 * the PERFORMER's result lifecycle, so a patient edit must never
 * borrow them — status stays "final" (the lab's result) and this
 * extension + note carry the distinction instead.
 */
export const PATIENT_CORRECTION_EXTENSION =
  "https://mediclarity.app/fhir/StructureDefinition/patient-correction";

export function labToFhirObservation(lab: NormalizedLab) {
  // Fail closed on the way out as well: a stored code is only emitted as a
  // standard LOINC coding when it is still the curated code for this canonical
  // name in the table. A code that was written before the table existed (or by
  // an older curation) is not presented as a standard concept — it is reported
  // in the note instead, so the receiving system sees the gap rather than an
  // unvalidated code.
  const validatedLoinc =
    lab.loinc && isCuratedCodeFor(lab.canonicalName, lab.loinc) ? lab.loinc : undefined;
  const legacyLoinc = lab.loinc && !validatedLoinc ? lab.loinc : undefined;
  const unreviewed = validatedLoinc && lab.loincReview !== "clinically_reviewed";
  const mapping = mappingProvenance(lab.normalization);
  // Stored rows carry a confidence tier the NormalizedLab type does not
  // surface; "corrected" means a patient edit superseded the printed
  // value (C04). It must never read as a lab-issued amendment.
  const patientCorrected = (lab as { confidence?: string }).confidence === "corrected";
  const ungrounded = lab.valueGrounded === false;
  const printedOriginal =
    patientCorrected && lab.original && lab.original.value !== undefined
      ? ` Printed original: ${lab.original.value}${lab.original.unit ? ` ${lab.original.unit}` : ""}.`
      : "";

  const note = [
    `Source: ${lab.sourceLab || lab.source}. Name/LOINC mappings are candidate normalizations and should be validated by the receiving clinical system.`,
    patientCorrected
      ? `This value was corrected by the patient after receipt; it is not a lab-issued amendment.${printedOriginal}`
      : "",
    ungrounded
      ? "This value could not be matched confidently to its printed line and should be reviewed against the source report."
      : "",
    unreviewed ? "The assigned code has not been clinically reviewed." : "",
    legacyLoinc
      ? `A previously assigned code (${legacyLoinc}) is not in the current curated table and is not emitted as a standard code; this record should be re-normalized.`
      : "",
    lab.localCode
      ? `No standard code is claimed for this analyte; local code ${lab.localCode}.`
      : "",
    !validatedLoinc && !legacyLoinc && !lab.localCode
      ? "No standard code is available for this analyte."
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    resourceType: "Observation",
    status: "final",
    category: [
      {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/observation-category",
            code: "laboratory",
            display: "Laboratory",
          },
        ],
      },
    ],
    code: {
      ...(validatedLoinc
        ? {
            coding: [
              { system: "http://loinc.org", code: validatedLoinc, display: lab.canonicalName },
            ],
          }
        : lab.localCode
          ? {
              coding: [{ system: LOCAL_ANALYTE_SYSTEM, code: lab.localCode, display: lab.test }],
            }
          : {}),
      // A standard code names the canonical concept; a local code is only a
      // handle, so the printed name stays the text a receiving system reads.
      text: validatedLoinc ? lab.canonicalName : lab.test,
    },
    // T4.3: a LOINC never leaves without the mapping that produced it.
    // F12: patient corrections are marked, never disguised as lab amendments.
    ...(() => {
      const extension: Array<{
        url: string;
        valueString?: string;
        valueBoolean?: boolean;
        extension?: Array<{ url: string; valueString: string }>;
      }> = [];
      if (validatedLoinc) {
        extension.push({
          url: MAPPING_PROVENANCE_EXTENSION,
          extension: [
            { url: "version", valueString: mapping.version },
            { url: "method", valueString: mapping.method },
          ],
        });
      }
      if (patientCorrected) {
        extension.push({ url: PATIENT_CORRECTION_EXTENSION, valueBoolean: true });
      }
      return extension.length > 0 ? { extension } : {};
    })(),
    // P4: an analyte with no curated standard code still needs a stable handle
    // for the receiving system, and it must not look like a LOINC code.
    ...(lab.localCode
      ? {
          identifier: [
            {
              system: "https://mediclarity.app/identifier/analyte-local-code",
              value: lab.localCode,
            },
          ],
        }
      : {}),
    effectiveDateTime: lab.date.toISOString(),
    valueQuantity: {
      value: lab.canonicalValue ?? lab.value,
      ...((lab.ucumUnit ?? lab.unit) ? { unit: lab.ucumUnit ?? lab.unit } : {}),
      ...(lab.ucumUnit ? { system: "http://unitsofmeasure.org", code: lab.ucumUnit } : {}),
    },
    ...(lab.refMin != null || lab.refMax != null
      ? {
          referenceRange: [
            {
              ...(lab.refMin != null
                ? { low: { value: lab.refMin, unit: lab.ucumUnit ?? lab.unit } }
                : {}),
              ...(lab.refMax != null
                ? { high: { value: lab.refMax, unit: lab.ucumUnit ?? lab.unit } }
                : {}),
            },
          ],
        }
      : {}),
    interpretation: [{ text: lab.flag }],
    note: [{ text: note }],
  };
}
