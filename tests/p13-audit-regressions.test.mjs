// P13 regression suite: pins every BLOCKER/MAJOR fix from the three-verifier audit.
import test from "node:test";
import assert from "node:assert/strict";
import { groundExtractedLabsToOcr } from "../src/server/llm/grounding.ts";
import { importFhirBundle } from "../src/lib/interop/fhir-import.ts";
import { assertAllowedGatewayUrl, assertProductionReady } from "../src/lib/env.ts";
import { withTenantFilter } from "../src/server/repositories/context.ts";
import { createScopedCollection } from "../src/server/repositories/scoped.ts";
import {
  buildRadiologyExplanation,
  formatWhatsAppReportNotice,
  isDosingOrPrescribingRequest,
  maskClinicalTokens,
  restoreAndVerifyClinicalTokens,
  structurePrescriptionLines,
} from "../src/lib/expansion/index.ts";

test("P13 N2 BLOCKER: refText-only invented range is dropped by groundExtractedLabsToOcr", () => {
  const [grounded] = groundExtractedLabsToOcr(
    [
      {
        test: "Hemoglobin",
        value: 14,
        unit: "g/dL",
        refMin: null,
        refMax: null,
        refText: "12.0-15.5",
        flag: "normal",
        printedCritical: false,
        source: "ocr",
      },
    ],
    "Hemoglobin 14.0 g/dL",
  );
  assert.equal(grounded.refText, undefined);
  assert.equal(grounded.groundingFailed, true);
  assert.equal(grounded.referenceRangeSource, "missing");
  assert.equal(grounded.flag, "unknown");
});

test("P13 N2 locality: numbers from unrelated lines do not ground invented refMin/refMax", () => {
  const [grounded] = groundExtractedLabsToOcr(
    [
      {
        test: "Hemoglobin",
        value: 14,
        unit: "g/dL",
        refMin: 12,
        refMax: 16,
        refText: null,
        flag: "normal",
        printedCritical: false,
        source: "ocr",
      },
    ],
    "Date: 2026-12-16\nPatient ID: 12\n\nHemoglobin 14.0 g/dL",
  );
  assert.equal(grounded.refMin, undefined);
  assert.equal(grounded.refMax, undefined);
  assert.equal(grounded.groundingFailed, true);
  assert.equal(grounded.flag, "unknown");
});

test("P13 N2 MAJOR: FHIR import flags unknown when referenceRange unit differs from valueQuantity", () => {
  const res = importFhirBundle({
    resourceType: "Bundle",
    type: "collection",
    entry: [
      {
        resource: {
          resourceType: "Observation",
          status: "final",
          code: { text: "Glucose, Fasting" },
          valueQuantity: { value: 5.0, unit: "mmol/L" },
          referenceRange: [
            {
              low: { value: 70, unit: "mg/dL" },
              high: { value: 99, unit: "mg/dL" },
            },
          ],
        },
      },
    ],
  });
  assert.equal(res.labs.length, 1);
  assert.equal(res.labs[0].flag, "unknown");
});

test("P13 N7 MAJOR: gateway URL guard blocks api.groq.com, non-HTTP schemes, and KMS local/aws in prod", () => {
  assert.throws(
    () => assertAllowedGatewayUrl("https://api.groq.com/openai", "production"),
    /hosted LLM host/,
  );
  assert.throws(
    () => assertAllowedGatewayUrl("file://localhost/etc/passwd", "production"),
    /http: or https:/,
  );
  assert.throws(
    () => assertAllowedGatewayUrl("https://user:pass@vllm.internal:8000", "production"),
    /credentials/,
  );
  const baseProd = {
    NODE_ENV: "production",
    MONGO_URI: "mongodb://127.0.0.1:27017/mediclarity",
    CLERK_SECRET_KEY: "sk_test_dummy",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_dummy",
    AUDIT_HASH_SECRET: "audit-secret-value-at-least-32-bytes-long",
    AI_PROVIDER: "gateway",
    LLM_GATEWAY_BASE_URL: "http://vllm.internal:8000",
    LLM_GATEWAY_MODEL: "qwen2.5:7b",
  };
  assert.throws(
    () => assertProductionReady({ ...baseProd, KMS_PROVIDER: "local" }),
    /KMS_PROVIDER=local/,
  );
  assert.throws(
    () => assertProductionReady({ ...baseProd, KMS_PROVIDER: "aws" }),
    /KMS_PROVIDER=aws/,
  );
  assert.throws(
    () =>
      assertProductionReady({
        ...baseProd,
        LLM_GATEWAY_FALLBACK_BASE_URL: "https://api.groq.com/openai",
      }),
    /hosted LLM host/,
  );
});

test("P13 N6 MAJOR: tenant repo blocks nested $where, pipeline updates, $setOnInsert/$rename owner, and $lookup", () => {
  assert.throws(
    () => withTenantFilter({ userId: "u1" }, "userId", { $and: [{ $where: "1==1" }] }),
    /\$where/,
  );
  let capturedUpdate = null;
  const fakeModel = {
    updateOne: (_f, u) => {
      capturedUpdate = u;
      return Promise.resolve({});
    },
    aggregate: () => [],
  };
  const scoped = createScopedCollection(fakeModel, { userId: "u1" }, "userId");
  assert.throws(
    () => scoped.updateOne({ _id: "1" }, [{ $set: { userId: "victim" } }]),
    /pipeline updates/,
  );
  scoped.updateOne(
    { _id: "1" },
    {
      $setOnInsert: { userId: "victim", note: "ok" },
      $rename: { other: "userId", a: "b" },
    },
  );
  assert.deepEqual(capturedUpdate.$setOnInsert, { note: "ok" });
  assert.deepEqual(capturedUpdate.$rename, { a: "b" });
  assert.throws(
    () => scoped.aggregate([{ $lookup: { from: "users", as: "u" } }]),
    /Disallowed aggregation stage/,
  );
});

test("P13 N1/N11/integrity MAJOR: P10 expansion modules protect comparators, %, red flags, and dosing asks", () => {
  const { maskedText, tokens } = maskClinicalTokens("LDL <= 100 mg/dL, HbA1c 6.5%, HDL >40 mg/dL", {
    enabled: true,
  });
  assert.ok(!maskedText.includes("<="));
  assert.ok(!maskedText.includes("%"));
  const restored = restoreAndVerifyClinicalTokens(maskedText, tokens, { enabled: true });
  assert.ok(restored.includes("<= 100 mg/dL"));
  assert.ok(restored.includes("6.5%"));
  assert.ok(restored.includes(">40 mg/dL"));

  assert.throws(
    () =>
      buildRadiologyExplanation({
        enabled: true,
        impressionText: "Small pneumothorax noted.",
        plainLanguageExplanation: "Nothing to worry about, this appears fine.",
      }),
    /reassure/,
  );
  assert.throws(
    () =>
      buildRadiologyExplanation({
        enabled: true,
        impressionText: "Mild opacity.",
        plainLanguageExplanation: "This is consistent with pneumonia.",
      }),
    /diagnostic assertions/,
  );

  assert.equal(isDosingOrPrescribingRequest("skip a dose today"), true);
  assert.equal(isDosingOrPrescribingRequest("stop taking metformin"), true);
  assert.equal(isDosingOrPrescribingRequest("prescribe something stronger"), true);
  assert.throws(() => structurePrescriptionLines([{ printedName: "   " }], { enabled: true }));
  assert.throws(() =>
    formatWhatsAppReportNotice({
      enabled: true,
      optedIn: true,
      reportLabel: "CBC",
      flaggedCount: 1,
      reportLink: "javascript:alert(1)",
    }),
  );
});
