// P7/P8: authenticated HTTPS ingress for HL7 v2.x ORU^R01 lab messages.
// Streams payload with a hard 1 MiB cap, returns deterministic synthetic output
// for sandbox keys, normalizes through the curated table, and emits FHIR R4
// Observations with mandatory information-only disclaimers.
import { authenticateApiKey, consumeApiKeyQuota } from "@/lib/api-keys";
import { aiDisclaimer } from "@/lib/disclaimers";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { labToFhirObservation } from "@/lib/fhir";
import { HL7_DEFAULT_MAX_BYTES, Hl7ParseError, parseHl7OruR01 } from "@/lib/interop/hl7-oru";
import { sandboxStructureResult } from "@/lib/lab-structure";
import { normalizeLabs } from "@/lib/labs";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

export async function POST(request: Request) {
  if (!isFeatureEnabled("labApi")) return featureDisabledResponse("labApi");
  const authorization = await authenticateApiKey(request.headers.get("x-api-key"), "/api/v1/hl7");
  if (!authorization.ok) {
    return Response.json({ error: authorization.error }, { status: authorization.status });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > HL7_DEFAULT_MAX_BYTES) {
    return Response.json({ error: "HL7 payload exceeds 1 MiB limit" }, { status: 413 });
  }

  const rawBody = await readBoundedText(request, HL7_DEFAULT_MAX_BYTES);
  if (rawBody === null) {
    return Response.json({ error: "HL7 payload exceeds 1 MiB limit" }, { status: 413 });
  }

  if (authorization.sandbox) {
    const demo = sandboxStructureResult();
    return Response.json({
      messageType: "ORU^R01",
      labCount: demo.labs.length,
      labs: demo.labs,
      fhir: demo.labs.map(labToFhirObservation),
      disclaimer: aiDisclaimer("api"),
      provenance: {
        normalizedAt: new Date().toISOString(),
        normalizationVersion: demo.labs[0]?.normalization.version ?? "2026-10-15",
        warning: "Candidate name and LOINC mappings require validation before clinical use.",
      },
      sandbox: true,
      synthetic: true,
    });
  }

  try {
    const parsed = parseHl7OruR01(rawBody);
    const quota = await consumeApiKeyQuota(authorization.apiKey._id);
    if (!quota.ok) {
      return Response.json({ error: quota.error }, { status: quota.status });
    }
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
      sandbox: false,
    });
  } catch (error) {
    if (error instanceof Hl7ParseError) {
      return Response.json({ error: error.message, code: error.code }, { status: 400 });
    }
    logger.error({ errName: error instanceof Error ? error.name : "unknown" }, "HL7 ingest failed");
    return Response.json({ error: "Failed to parse HL7 message" }, { status: 500 });
  }
}
