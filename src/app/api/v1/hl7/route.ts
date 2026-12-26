// P7/P8: authenticated HTTPS ingress for HL7 v2.x ORU^R01 lab messages.
// Parses observations with strict bounds (1 MiB / 2,000 segments), normalizes
// through the curated table (never bypassing normalizeLabs), and returns FHIR
// R4 Observation resources plus mandatory information-only disclaimers.
import { authenticateAndMeterApiKey } from "@/lib/api-keys";
import { aiDisclaimer } from "@/lib/disclaimers";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { labToFhirObservation } from "@/lib/fhir";
import { HL7_DEFAULT_MAX_BYTES, Hl7ParseError, parseHl7OruR01 } from "@/lib/interop/hl7-oru";
import { normalizeLabs } from "@/lib/labs";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isFeatureEnabled("labApi")) return featureDisabledResponse("labApi");
  const authorization = await authenticateAndMeterApiKey(
    request.headers.get("x-api-key"),
    "/api/v1/hl7",
  );
  if (!authorization.ok) {
    return Response.json({ error: authorization.error }, { status: authorization.status });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > HL7_DEFAULT_MAX_BYTES) {
    return Response.json({ error: "HL7 payload exceeds 1 MiB limit" }, { status: 413 });
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > HL7_DEFAULT_MAX_BYTES) {
    return Response.json({ error: "HL7 payload exceeds 1 MiB limit" }, { status: 413 });
  }

  try {
    const parsed = parseHl7OruR01(rawBody);
    const labs = normalizeLabs(parsed.extractedLabs, new Date());
    return Response.json({
      messageType: parsed.msh.messageType,
      labCount: labs.length,
      labs,
      fhir: labs.map(labToFhirObservation),
      disclaimer: aiDisclaimer("api"),
      provenance: {
        normalizedAt: new Date().toISOString(),
        normalizationVersion: labs[0]?.normalization.version ?? "2026-10-15",
        warning: "Candidate name and LOINC mappings require validation before clinical use.",
      },
      sandbox: Boolean(authorization.sandbox),
    });
  } catch (error) {
    if (error instanceof Hl7ParseError) {
      return Response.json({ error: error.message, code: error.code }, { status: 400 });
    }
    logger.error({ errName: error instanceof Error ? error.name : "unknown" }, "HL7 ingest failed");
    return Response.json({ error: "Failed to parse HL7 message" }, { status: 500 });
  }
}
