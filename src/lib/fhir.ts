import type { NormalizedLab } from "@/lib/labs";
// Relative with an explicit extension: this module is imported directly by the
// node test runner (tests/platform-safety.test.mjs), which has no `@/` alias.
import { lookupCuratedLoinc } from "./loinc.ts";

export function labToFhirObservation(lab: NormalizedLab) {
  // Fail closed on the way out as well: a stored code is only emitted as a
  // standard LOINC coding when it still matches the curated table. A code that
  // was written before the curated table existed (or by an older alias map) is
  // not presented as a standard concept — it is reported in the note instead, so
  // the receiving system sees the gap rather than an unvalidated code.
  const curated = lookupCuratedLoinc(lab.canonicalName);
  const validatedLoinc = curated && lab.loinc === curated.loinc ? curated.loinc : undefined;
  const legacyLoinc = lab.loinc && !validatedLoinc ? lab.loinc : undefined;
  const unreviewed = validatedLoinc && lab.loincReview !== "clinician_reviewed";

  const note = [
    `Source: ${lab.sourceLab || lab.source}. Name/LOINC mappings are candidate normalizations and should be validated by the receiving clinical system.`,
    unreviewed ? "The assigned code is transcribed but unreviewed." : "",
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
        : {}),
      text: lab.canonicalName,
    },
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
      value: lab.value,
      ...(lab.unit ? { unit: lab.unit, system: "http://unitsofmeasure.org", code: lab.unit } : {}),
    },
    ...(lab.refMin != null || lab.refMax != null
      ? {
          referenceRange: [
            {
              ...(lab.refMin != null ? { low: { value: lab.refMin, unit: lab.unit } } : {}),
              ...(lab.refMax != null ? { high: { value: lab.refMax, unit: lab.unit } } : {}),
            },
          ],
        }
      : {}),
    interpretation: [{ text: lab.flag }],
    note: [{ text: note }],
  };
}
