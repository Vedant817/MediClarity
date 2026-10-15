import type { NormalizedLab } from "@/lib/labs";

export function labToFhirObservation(lab: NormalizedLab) {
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
      ...(lab.loinc
        ? { coding: [{ system: "http://loinc.org", code: lab.loinc, display: lab.canonicalName }] }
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
    note: [
      {
        text: `Source: ${lab.sourceLab || lab.source}. Name/LOINC mappings are candidate normalizations and should be validated by the receiving clinical system.${lab.loincReview === "provisional_unreviewed" ? " The assigned code is unreviewed." : ""}${lab.localCode ? ` No standard code is claimed for this analyte; local code ${lab.localCode}.` : ""}`,
      },
    ],
  };
}
