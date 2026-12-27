import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { LOCAL_ANALYTE_SYSTEM, MAPPING_PROVENANCE_EXTENSION } from "../src/lib/fhir.ts";
import { validateObservation } from "../src/lib/fhir-validation.ts";
import {
  FHIR_OBSERVATION_INTERPRETATION_SYSTEM,
  FHIR_PATIENT_REF_SYSTEM,
  FHIR_V2_0074_SYSTEM,
  buildFhirBundle,
  validateBundleReferences,
} from "../src/lib/interop/fhir-bundle.ts";
import {
  FHIR_IMPORT_MAX_ENTRIES,
  FhirImportError,
  importFhirBundle,
} from "../src/lib/interop/fhir-import.ts";
import { FhirServerSink, FhirSinkConfigError, MedplumSink } from "../src/lib/interop/fhir-sink.ts";
import { normalizeLab } from "../src/lib/labs.ts";

function startFakeServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString("utf8");
        await handler(req, body, res);
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : "server error" }));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind ephemeral port"));
        return;
      }
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test("1. buildFhirBundle constructs Patient, Organization, Specimen, DiagnosticReport, and Observations with 100% resolving urn:uuid references", () => {
  const hba1c = normalizeLab({
    test: "HbA1c",
    value: 7.1,
    unit: "%",
    refMin: 4.0,
    refMax: 5.6,
    reportDate: "2026-10-01T09:00:00.000Z",
    sourceLab: "Metro Diagnostics",
  });
  const glucose = normalizeLab({
    test: "Fasting Blood Sugar",
    value: 92,
    unit: "mg/dL",
    refMin: 70,
    refMax: 99,
    reportDate: "2026-10-01T09:00:00.000Z",
    sourceLab: "Metro Diagnostics",
  });

  const bundle = buildFhirBundle({
    labs: [hba1c, glucose],
    type: "document",
    patient: {
      identifier: "PAT-SYNTH-01",
      name: "Aarav Synthetic",
      gender: "male",
      birthDate: "1988-05-14",
    },
    specimen: {
      type: "Whole blood",
      collectedDateTime: "2026-10-01T08:15:00.000Z",
    },
    report: {
      title: "Diabetes Panel",
      presentedForm: [
        {
          contentType: "application/pdf",
          url: "https://example.invalid/reports/synthetic.pdf",
          title: "Original Lab PDF",
        },
      ],
    },
  });

  assert.equal(bundle.resourceType, "Bundle");
  assert.equal(bundle.type, "document");

  const types = bundle.entry.map((e) => e.resource.resourceType);
  assert.deepEqual(types, [
    "Patient",
    "Organization",
    "Specimen",
    "DiagnosticReport",
    "Observation",
    "Observation",
  ]);

  for (const entry of bundle.entry) {
    assert.ok(entry.fullUrl.startsWith("urn:uuid:"));
    if (entry.resource.resourceType === "Observation") {
      assert.deepEqual(validateObservation(entry.resource), []);
    }
  }

  const report = bundle.entry.find((e) => e.resource.resourceType === "DiagnosticReport")?.resource;
  assert.equal(report.status, "final");
  assert.equal(report.category[0].coding[0].system, FHIR_V2_0074_SYSTEM);
  assert.equal(report.category[0].coding[0].code, "LAB");
  assert.equal(report.code.text, "Diabetes Panel");
  assert.equal(report.result.length, 2);
  assert.equal(report.presentedForm.length, 1);

  const obs1 = bundle.entry[4].resource;
  assert.equal(obs1.interpretation[0].coding[0].system, FHIR_OBSERVATION_INTERPRETATION_SYSTEM);
  assert.equal(obs1.interpretation[0].coding[0].code, "H");
  assert.equal(obs1.referenceRange[0].low.value, 4);
  assert.equal(obs1.referenceRange[0].high.value, 5.6);

  const obs2 = bundle.entry[5].resource;
  assert.equal(obs2.interpretation[0].coding[0].code, "N");

  const refCheck = validateBundleReferences(bundle);
  assert.equal(refCheck.valid, true);
  assert.deepEqual(refCheck.errors, []);
  assert.ok(refCheck.resolvedReferences >= 8);
});

test("2. Lab API mode omits Patient resource and uses subject.identifier opaque patientRef", () => {
  const lab = normalizeLab({
    test: "Creatinine",
    value: 1.0,
    unit: "mg/dL",
    refMin: 0.7,
    refMax: 1.3,
    sourceLab: "Lab API Partner",
  });

  const bundle = buildFhirBundle({
    labs: [lab],
    patientRef: "opaque-lab-patient-42",
    omitPatientResource: true,
  });

  assert.equal(
    bundle.entry.some((e) => e.resource.resourceType === "Patient"),
    false,
  );
  const report = bundle.entry.find((e) => e.resource.resourceType === "DiagnosticReport")?.resource;
  const obs = bundle.entry.find((e) => e.resource.resourceType === "Observation")?.resource;
  assert.deepEqual(report.subject, {
    identifier: { system: FHIR_PATIENT_REF_SYSTEM, value: "opaque-lab-patient-42" },
  });
  assert.deepEqual(obs.subject, {
    identifier: { system: FHIR_PATIENT_REF_SYSTEM, value: "opaque-lab-patient-42" },
  });
  assert.equal(validateBundleReferences(bundle).valid, true);
});

test("3. validateBundleReferences catches broken urn:uuid, ResourceType/id, contained refs, and duplicate fullUrls", () => {
  const lab = normalizeLab({ test: "HbA1c", value: 6.2, unit: "%", refMin: 4, refMax: 5.6 });
  const bundle = buildFhirBundle({ labs: [lab] });

  // Broken urn:uuid link
  const brokenUrn = structuredClone(bundle);
  brokenUrn.entry[0].resource.result.push({ reference: "urn:uuid:does-not-exist" });
  const res1 = validateBundleReferences(brokenUrn);
  assert.equal(res1.valid, false);
  assert.equal(res1.brokenReferences.length, 1);
  assert.equal(res1.brokenReferences[0].reference, "urn:uuid:does-not-exist");

  // Broken ResourceType/id link and #contained link
  const brokenRel = structuredClone(bundle);
  brokenRel.entry[1].resource.performer = [{ reference: "Organization/missing-org" }];
  brokenRel.entry[1].resource.specimen = [{ reference: "#missing-specimen" }];
  const res2 = validateBundleReferences(brokenRel);
  assert.equal(res2.valid, false);
  assert.equal(res2.brokenReferences.length, 2);

  // Duplicate fullUrl
  const dup = structuredClone(bundle);
  dup.entry[1].fullUrl = dup.entry[0].fullUrl;
  const res3 = validateBundleReferences(dup);
  assert.equal(res3.valid, false);
  assert.deepEqual(res3.duplicateFullUrls, [dup.entry[0].fullUrl]);
});

test("4. No invented reference ranges: missing range emits no referenceRange and no interpretation", () => {
  const missingRangeLab = normalizeLab({
    test: "Sodium",
    value: 140,
    unit: "mmol/L",
    flag: "high", // model-guessed flag without a printed range must be ignored
  });
  assert.equal(missingRangeLab.referenceRangeSource, "not_provided");
  assert.equal(missingRangeLab.flag, "unknown");

  // Also test defense-in-depth if a malformed NormalizedLab carries stray bounds while not_provided
  const strayBoundsLab = {
    ...missingRangeLab,
    refMin: 135,
    refMax: 145,
    referenceRangeSource: "not_provided",
  };

  const bundle = buildFhirBundle({ labs: [missingRangeLab, strayBoundsLab] });
  const observations = bundle.entry
    .filter((e) => e.resource.resourceType === "Observation")
    .map((e) => e.resource);

  assert.equal(observations.length, 2);
  for (const obs of observations) {
    assert.deepEqual(validateObservation(obs), []);
    assert.equal("referenceRange" in obs, false);
    assert.equal("interpretation" in obs, false);
  }
});

test("5. Fail-closed LOINC: unknown or mismatched LOINC uses LOCAL_ANALYTE_SYSTEM and code.text = printed name", () => {
  const curated = normalizeLab({ test: "HbA1c", value: 5.9, unit: "%" });
  const unknown = normalizeLab({ test: "Custom Biomarker XYZ", value: 12, unit: "U/L" });

  // Tampered/legacy mismatched LOINC: HbA1c LOINC attached to Creatinine canonicalName
  const mismatchedLoincLab = {
    ...normalizeLab({ test: "Creatinine Printed", value: 0.9, unit: "mg/dL" }),
    canonicalName: "Creatinine",
    loinc: "4548-4", // belongs to HbA1c, NOT Creatinine
    localCode: undefined,
  };

  // Completely fabricated LOINC
  const unknownLoincLab = {
    ...unknown,
    loinc: "99999-9",
  };

  const bundle = buildFhirBundle({
    labs: [curated, unknown, mismatchedLoincLab, unknownLoincLab],
  });
  const observations = bundle.entry
    .filter((e) => e.resource.resourceType === "Observation")
    .map((e) => e.resource);

  // Curated analyte emits http://loinc.org + provenance extension
  assert.equal(observations[0].code.coding[0].system, "http://loinc.org");
  assert.equal(observations[0].code.coding[0].code, "4548-4");
  assert.equal(observations[0].extension[0].url, MAPPING_PROVENANCE_EXTENSION);

  // Unmapped, mismatched, and fabricated LOINCs NEVER emit http://loinc.org
  for (const idx of [1, 2, 3]) {
    const obs = observations[idx];
    assert.deepEqual(validateObservation(obs), []);
    assert.equal(obs.code.coding[0].system, LOCAL_ANALYTE_SYSTEM);
    assert.equal(obs.extension, undefined);
    assert.ok(obs.note[0].text.length > 0);
  }
  assert.equal(observations[1].code.text, "Custom Biomarker XYZ");
  assert.equal(observations[2].code.text, "Creatinine Printed");
  assert.ok(observations[2].code.coding[0].code.startsWith("MC-UNMAPPED-"));
  assert.ok(observations[2].note[0].text.includes("4548-4"));
});

test("6. Export -> Import round-trip preserves values, units, lab-provided ranges, flags, and sourceLab", () => {
  const lab1 = normalizeLab({
    test: "HbA1c",
    value: 7.4,
    unit: "%",
    refMin: 4.0,
    refMax: 5.6,
    refText: "4.0 - 5.6 %",
    reportDate: "2026-10-10T10:30:00.000Z",
    sourceLab: "Apollo Diagnostics",
  });
  const lab2 = normalizeLab({
    test: "Unknown Marker Alpha",
    value: 42,
    unit: "U/L",
    reportDate: "2026-10-10T10:30:00.000Z",
    sourceLab: "Apollo Diagnostics",
  });

  const bundle = buildFhirBundle({ labs: [lab1, lab2] });
  const imported = importFhirBundle(bundle);

  assert.equal(imported.labs.length, 2);

  const r1 = imported.labs[0];
  assert.equal(r1.source, "fhir");
  assert.equal(r1.canonicalName, "HbA1c");
  assert.equal(r1.loinc, "4548-4");
  assert.equal(r1.value, 7.4);
  assert.equal(r1.unit, "%");
  assert.equal(r1.ucumUnit, "%");
  assert.equal(r1.refMin, 4.0);
  assert.equal(r1.refMax, 5.6);
  assert.equal(r1.refText, "4.0 - 5.6 %");
  assert.equal(r1.referenceRangeSource, "lab_provided");
  assert.equal(r1.flag, "high");
  assert.equal(r1.sourceLab, "Apollo Diagnostics");
  assert.equal(r1.date.toISOString(), "2026-10-10T10:30:00.000Z");

  const r2 = imported.labs[1];
  assert.equal(r2.source, "fhir");
  assert.equal(r2.test, "Unknown Marker Alpha");
  assert.equal(r2.loinc, undefined);
  assert.equal(r2.localCode, lab2.localCode);
  assert.equal(r2.value, 42);
  assert.equal(r2.unit, "U/L");
  assert.equal(r2.referenceRangeSource, "not_provided");
  assert.equal(r2.flag, "unknown");
  assert.equal(r2.sourceLab, "Apollo Diagnostics");
});

test("7. importFhirBundle preserves unknown external LOINC as metadata and never trusts interpretation without referenceRange", () => {
  const externalBundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      {
        fullUrl: "urn:uuid:obs-ext-1",
        resource: {
          resourceType: "Observation",
          status: "final",
          code: {
            coding: [
              {
                system: "http://loinc.org",
                code: "88888-8",
                display: "Exotic External Panel",
              },
            ],
            text: "Exotic External Panel",
          },
          valueQuantity: {
            value: 15.5,
            unit: "ng/mL",
            system: "http://unitsofmeasure.org",
            code: "ng/mL",
          },
          // Rogue interpretation without any referenceRange must still yield flag: "unknown"
          interpretation: [
            {
              coding: [
                {
                  system: FHIR_OBSERVATION_INTERPRETATION_SYSTEM,
                  code: "H",
                  display: "High",
                },
              ],
            },
          ],
        },
      },
    ],
  };

  const imported = importFhirBundle(externalBundle);
  assert.equal(imported.labs.length, 1);

  const lab = imported.labs[0];
  assert.equal(lab.source, "fhir");
  assert.equal(lab.loinc, undefined);
  assert.ok(lab.localCode?.startsWith("MC-UNMAPPED-"));
  assert.equal(lab.unmappedExternalLoinc, "88888-8");
  assert.deepEqual(lab.sourceCodings, [
    { system: "http://loinc.org", code: "88888-8", display: "Exotic External Panel" },
  ]);
  assert.equal(lab.referenceRangeSource, "not_provided");
  assert.equal(lab.flag, "unknown");
  assert.equal(lab.flagAsPrinted, "high");
  assert.equal(lab.normalization.loincMapping, "none");
});

test("8. importFhirBundle enforces entry bounds and rejects non-Bundle or malformed payloads cleanly without PHI", () => {
  assert.throws(
    () => importFhirBundle({ resourceType: "Patient", id: "Secret Name" }),
    (err) => err instanceof FhirImportError && err.code === "INVALID_BUNDLE",
  );

  assert.throws(
    () => importFhirBundle("{not-json"),
    (err) => err instanceof FhirImportError && err.code === "INVALID_JSON",
  );

  const oversized = {
    resourceType: "Bundle",
    type: "collection",
    entry: Array.from({ length: FHIR_IMPORT_MAX_ENTRIES + 1 }, () => ({
      resource: { resourceType: "Observation", status: "final", code: { text: "X" } },
    })),
  };
  assert.throws(
    () => importFhirBundle(oversized),
    (err) => err instanceof FhirImportError && err.code === "TOO_MANY_ENTRIES",
  );

  const malformedObs = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      {
        resource: {
          resourceType: "Observation",
          status: "final",
          code: { text: "Patient John Doe Secret Test" },
          valueQuantity: { value: "NaN-string" },
        },
      },
    ],
  };
  assert.throws(
    () => importFhirBundle(malformedObs),
    (err) =>
      err instanceof FhirImportError &&
      err.code === "MALFORMED_OBSERVATION" &&
      !err.message.includes("John Doe"),
  );
});

test("9. FhirServerSink enforces HTTPS, sends Bearer transaction POST, and parses idMap cleanly", async () => {
  assert.throws(
    () => new FhirServerSink({ baseUrl: "http://fhir.remote.example/r4" }),
    FhirSinkConfigError,
  );
  assert.throws(
    () => new FhirServerSink({ baseUrl: "http://127.0.0.1:8080", requireHttps: true }),
    FhirSinkConfigError,
  );
  assert.throws(
    () => new FhirServerSink({ baseUrl: "https://user:secret@fhir.remote.example/r4" }),
    FhirSinkConfigError,
  );

  const requests = [];
  const server = await startFakeServer((req, body, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: JSON.parse(body),
    });
    const parsed = JSON.parse(body);
    if (req.headers["x-trigger-error"] === "1") {
      res.statusCode = 422;
      res.setHeader("content-type", "application/fhir+json");
      res.end(
        JSON.stringify({
          resourceType: "OperationOutcome",
          issue: [{ severity: "error", code: "invalid", diagnostics: "PHI SECRET PATIENT NAME" }],
        }),
      );
      return;
    }

    res.statusCode = 200;
    res.setHeader("content-type", "application/fhir+json");
    res.end(
      JSON.stringify({
        resourceType: "Bundle",
        type: "transaction-response",
        entry: parsed.entry.map((entry, idx) => ({
          response: {
            status: "201 Created",
            location: `${entry.resource.resourceType}/srv-${idx + 1}`,
          },
        })),
      }),
    );
  });

  try {
    const lab = normalizeLab({ test: "HbA1c", value: 6.4, unit: "%", refMin: 4, refMax: 5.6 });
    const bundle = buildFhirBundle({ labs: [lab] });

    const sink = new FhirServerSink({
      baseUrl: server.baseUrl,
      getAccessToken: () => "test-bearer-token-xyz",
    });
    const okResult = await sink.sendBundle(bundle, {
      idempotencyKey: "idem-001",
      requestId: "req-001",
    });

    assert.equal(okResult.ok, true);
    assert.ok(okResult.idMap);
    assert.equal(Object.keys(okResult.idMap).length, bundle.entry.length);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].headers.authorization, "Bearer test-bearer-token-xyz");
    assert.equal(requests[0].headers["idempotency-key"], "idem-001");
    assert.equal(requests[0].body.type, "transaction");
    assert.equal(requests[0].body.entry[0].request.method, "POST");

    // Error response never echoes OperationOutcome diagnostics (PHI protection)
    const errSink = new FhirServerSink({
      baseUrl: server.baseUrl,
      headers: { "x-trigger-error": "1" },
    });
    const errResult = await errSink.sendBundle(bundle);
    assert.equal(errResult.ok, false);
    assert.equal(errResult.status, 422);
    assert.ok(errResult.error.includes("422"));
    assert.ok(errResult.error.includes("invalid"));
    assert.equal(errResult.error.includes("PHI SECRET"), false);
  } finally {
    await server.close();
  }
});

test("10. MedplumSink supports feature flag off, HTTPS prod enforcement, OAuth2 token exchange, and transaction POST", async () => {
  const lab = normalizeLab({
    test: "Creatinine",
    value: 1.1,
    unit: "mg/dL",
    refMin: 0.7,
    refMax: 1.3,
  });
  const bundle = buildFhirBundle({ labs: [lab] });

  // Feature-flag off returns disabled without network calls or requiring credentials
  const disabledSink = new MedplumSink({
    baseUrl: "https://api.medplum.com",
    enabled: false,
  });
  const disabledRes = await disabledSink.sendBundle(bundle);
  assert.equal(disabledRes.ok, false);
  assert.match(disabledRes.error, /disabled/i);

  // HTTP rejected outside localhost and in prod mode (requireHttps: true)
  assert.throws(
    () =>
      new MedplumSink({
        baseUrl: "http://medplum.example.com",
        enabled: true,
        clientId: "cid",
        clientSecret: "csec",
      }),
    FhirSinkConfigError,
  );
  assert.throws(
    () =>
      new MedplumSink({
        baseUrl: "http://127.0.0.1:8103",
        enabled: true,
        requireHttps: true,
        clientId: "cid",
        clientSecret: "csec",
      }),
    FhirSinkConfigError,
  );

  let tokenCalls = 0;
  let fhirCalls = 0;
  const server = await startFakeServer((req, body, res) => {
    if (req.url === "/oauth2/token") {
      tokenCalls += 1;
      const params = new URLSearchParams(body);
      if (
        params.get("grant_type") !== "client_credentials" ||
        params.get("client_id") !== "medplum-client-id" ||
        params.get("client_secret") !== "super-secret-value"
      ) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "invalid_client" }));
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ access_token: "medplum-oauth-token-1", expires_in: 3600 }));
      return;
    }

    if (req.url === "/fhir/R4") {
      fhirCalls += 1;
      assert.equal(req.headers.authorization, "Bearer medplum-oauth-token-1");
      const parsed = JSON.parse(body);
      assert.equal(parsed.type, "transaction");
      res.statusCode = 200;
      res.setHeader("content-type", "application/fhir+json");
      res.end(
        JSON.stringify({
          resourceType: "Bundle",
          type: "transaction-response",
          entry: parsed.entry.map((entry, i) => ({
            resource: { resourceType: entry.resource.resourceType, id: `mp-${i + 1}` },
          })),
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  try {
    const sink = new MedplumSink({
      baseUrl: server.baseUrl,
      enabled: true,
      clientId: "medplum-client-id",
      clientSecret: "super-secret-value",
    });

    const res1 = await sink.sendBundle(bundle);
    assert.equal(res1.ok, true);
    assert.ok(res1.idMap);
    assert.equal(
      res1.idMap[bundle.entry[0].fullUrl],
      `${bundle.entry[0].resource.resourceType}/mp-1`,
    );

    // Second call reuses cached OAuth token
    const res2 = await sink.sendBundle(bundle);
    assert.equal(res2.ok, true);
    assert.equal(tokenCalls, 1);
    assert.equal(fhirCalls, 2);

    // Invalid credentials never leak clientId/clientSecret in error message
    const badSink = new MedplumSink({
      baseUrl: server.baseUrl,
      enabled: true,
      clientId: "wrong-id-12345",
      clientSecret: "secret-should-never-appear",
    });
    const badRes = await badSink.sendBundle(bundle);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 401);
    assert.equal(badRes.error.includes("secret-should-never-appear"), false);
    assert.equal(badRes.error.includes("wrong-id-12345"), false);
  } finally {
    await server.close();
  }
});
