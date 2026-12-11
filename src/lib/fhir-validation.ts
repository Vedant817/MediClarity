// P6: in-house validation of exported FHIR Observation resources.
//
// The R4 base invariants we rely on, encoded so a change to the builder cannot
// silently emit an invalid resource: required fields, absolute code systems,
// one value[x], UCUM for quantities, parseable dates and sane reference ranges.
// This is not the full HL7 validator; it is the subset this product emits.

const STATUSES = new Set([
  "registered",
  "preliminary",
  "final",
  "amended",
  "corrected",
  "cancelled",
  "entered-in-error",
  "unknown",
]);

const ABSOLUTE_URI = /^[a-z][a-z0-9+.-]*:\/\//i;

type Json = Record<string, unknown>;

export function validateObservation(resource: unknown): string[] {
  const problems: string[] = [];
  if (!resource || typeof resource !== "object" || Array.isArray(resource)) {
    return ["not an object"];
  }
  const observation = resource as Json;
  if (observation.resourceType !== "Observation") {
    problems.push("resourceType must be Observation");
  }
  if (!STATUSES.has(String(observation.status))) {
    problems.push(`status ${String(observation.status)} is not a FHIR status`);
  }

  const code = observation.code as Json | undefined;
  const coding = (code?.coding ?? []) as Json[];
  if (!code || (!code.text && coding.length === 0)) {
    problems.push("code needs text or at least one coding");
  }
  for (const entry of coding) {
    if (!entry.code) continue;
    if (!ABSOLUTE_URI.test(String(entry.system ?? ""))) {
      problems.push(`coding ${String(entry.code)} has no absolute system URI`);
    }
    if (entry.system === "http://loinc.org" && !/^\d+-\d+$/.test(String(entry.code))) {
      problems.push(`LOINC code ${String(entry.code)} is not LOINC-shaped`);
    }
  }

  const valueKeys = Object.keys(observation).filter((key) => key.startsWith("value"));
  if (valueKeys.length !== 1) {
    problems.push(`exactly one value[x] is required, found ${valueKeys.length}`);
  }
  const quantity = observation.valueQuantity as Json | undefined;
  if (valueKeys[0] === "valueQuantity") {
    if (!quantity || typeof quantity.value !== "number") {
      problems.push("valueQuantity.value must be a number");
    } else {
      if (quantity.system !== undefined && quantity.system !== "http://unitsofmeasure.org") {
        problems.push("a quantity with a system must use UCUM");
      }
      if (quantity.code !== undefined && quantity.unit === undefined) {
        problems.push("a UCUM code needs its unit");
      }
    }
  }

  if (
    observation.effectiveDateTime !== undefined &&
    Number.isNaN(Date.parse(String(observation.effectiveDateTime)))
  ) {
    problems.push("effectiveDateTime is not a date");
  }

  for (const range of (observation.referenceRange ?? []) as Json[]) {
    const low = range.low as Json | undefined;
    const high = range.high as Json | undefined;
    if (low && high) {
      if (
        typeof low.value === "number" &&
        typeof high.value === "number" &&
        low.value > high.value
      ) {
        problems.push(`referenceRange low ${low.value} is above high ${high.value}`);
      }
      if ((low.unit ?? null) !== (high.unit ?? null)) {
        problems.push("referenceRange bounds use different units");
      }
    }
  }

  return problems;
}
