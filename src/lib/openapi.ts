// OpenAPI 3.1 description of the Lab API (Goal 7/7). Hand-built object
// (no swagger dependency); kept in sync with the routes by tests that
// assert every documented path exists as a route file.
import { PRODUCT_CATALOG, formatMoney } from "@/config/product";

export function labApiOpenApi() {
  const usage = PRODUCT_CATALOG.lab.prices;
  return {
    openapi: "3.1.0",
    info: {
      title: "MediClarity Lab API",
      version: "1.0.0",
      description:
        "Structure laboratory documents (PDF/photo URLs) into normalized lab rows with FHIR Observation resources and a plain-language summary. " +
        "Authentication: x-api-key header (mc_live_… keys; mc_sandbox_… keys return deterministic synthetic results and are never metered). " +
        `Usage pricing: ${usage.USD ? formatMoney(usage.USD.usage ?? 0, "USD") : "—"} per report (USD) / ${usage.INR ? formatMoney(usage.INR.usage ?? 0, "INR") : "—"} per report (INR), metered per processed document. ` +
        "Candidates mappings require validation before clinical use. Information only — not a diagnostic service.",
    },
    servers: [{ url: "/" }],
    paths: {
      "/api/v1/structure": {
        post: {
          summary: "Structure a document synchronously",
          operationId: "structureDocument",
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              schema: { type: "string", maxLength: 128 },
              description: "Deduplicates usage metering for retries of the same request.",
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/StructureRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Structured result",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/StructureResult" },
                },
              },
            },
            "400": { description: "Invalid documentUrl or document" },
            "401": { description: "Invalid API key" },
            "403": { description: "AI consent withdrawn or feature disabled" },
            "422": { description: "No text extracted / processing failed" },
            "429": { description: "Rate limit, monthly quota, or AI budget exceeded" },
            "503": { description: "AI task disabled by kill switch or billing not configured" },
          },
        },
      },
      "/api/v1/jobs": {
        post: {
          summary: "Queue async structuring with optional signed webhook",
          operationId: "createJob",
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              schema: { type: "string", maxLength: 128 },
              description:
                "Replaying the same key returns the existing job instead of creating a duplicate.",
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateJobRequest" },
              },
            },
          },
          responses: {
            "201": {
              description: "Job created (webhookSecret returned once when callbackUrl is set)",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/JobCreated" },
                },
              },
            },
            "400": { description: "Invalid payload or callbackUrl" },
            "401": { description: "Invalid API key" },
            "429": { description: "Rate limit or quota exceeded" },
          },
        },
      },
      "/api/v1/jobs/{id}": {
        get: {
          summary: "Poll a job",
          operationId: "getJob",
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Job status and result",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/JobStatus" },
                },
              },
            },
            "404": { description: "Job not found for this API key" },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "x-api-key",
          description:
            "Live keys (mc_live_…) are metered per report; sandbox keys (mc_sandbox_…) return synthetic results and are never metered.",
        },
      },
      schemas: {
        StructureRequest: {
          type: "object",
          required: ["documentUrl"],
          properties: {
            documentUrl: {
              type: "string",
              format: "uri",
              description:
                "Public HTTPS URL of the document (fetched server-side with SSRF protections).",
            },
            sourceLab: { type: "string", maxLength: 160 },
            sourceCountry: { type: "string", maxLength: 80 },
            reportDate: { type: "string", example: "2026-01-15" },
          },
        },
        CreateJobRequest: {
          type: "object",
          required: ["documentUrl"],
          properties: {
            documentUrl: { type: "string", format: "uri" },
            sourceLab: { type: "string", maxLength: 160 },
            sourceCountry: { type: "string", maxLength: 80 },
            reportDate: { type: "string", example: "2026-01-15" },
            callbackUrl: {
              type: "string",
              format: "uri",
              description:
                "Public HTTPS endpoint receiving signed job.completed / job.failed webhooks (HMAC-SHA256 over timestamp.body).",
            },
          },
        },
        StructureResult: {
          type: "object",
          properties: {
            labs: { type: "array", items: { $ref: "#/components/schemas/LabRow" } },
            fhir: { type: "array", items: { type: "object" } },
            summary: { type: "string" },
            synthetic: { type: "boolean", description: "true for sandbox-key responses" },
          },
        },
        LabRow: {
          type: "object",
          properties: {
            test: { type: "string" },
            canonicalName: { type: "string" },
            value: { type: "number" },
            unit: { type: "string" },
            refMin: { type: "number" },
            refMax: { type: "number" },
            flag: { type: "string", enum: ["normal", "high", "low", "unknown"] },
            original: { type: "object" },
          },
        },
        JobCreated: {
          type: "object",
          properties: {
            jobId: { type: "string" },
            status: { type: "string", enum: ["queued", "processing", "completed", "failed"] },
            created: { type: "boolean" },
            webhookSecret: {
              type: "string",
              nullable: true,
              description:
                "Returned once at creation when callbackUrl is set; use it to verify X-MediClarity-Signature.",
            },
          },
        },
        JobStatus: {
          type: "object",
          properties: {
            jobId: { type: "string" },
            status: { type: "string", enum: ["queued", "processing", "completed", "failed"] },
            result: { $ref: "#/components/schemas/StructureResult" },
            error: { type: "object", nullable: true },
            callbackAttempts: { type: "integer" },
          },
        },
      },
    },
  } as const;
}
