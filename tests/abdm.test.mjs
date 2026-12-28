import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { AbdmAdapter, AbdmAdapterError, MockAbdmGateway } from "../src/lib/interop/abdm/client.ts";
import { ABDM_HEALTH_INFO_TYPES } from "../src/lib/interop/abdm/types.ts";
import {
  ABDM_CRYPTO_ALGORITHM,
  AbdmCryptoError,
  decryptHealthInfoPayload,
  encryptHealthInfoPayload,
  generateEcdhKeyPair,
} from "../src/lib/interop/abdm/crypto.ts";

test("ABDM_HEALTH_INFO_TYPES covers all 8 official HI types including Invoice", () => {
  assert.equal(ABDM_HEALTH_INFO_TYPES.length, 8);
  assert.ok(ABDM_HEALTH_INFO_TYPES.includes("Invoice"));
});

test("generates distinct X25519 keypairs and 32-byte nonces", () => {
  const kp1 = generateEcdhKeyPair();
  const kp2 = generateEcdhKeyPair();

  assert.notEqual(kp1.publicKey, kp2.publicKey);
  assert.notEqual(kp1.privateKey, kp2.privateKey);
  assert.notEqual(kp1.nonce, kp2.nonce);
  assert.equal(Buffer.from(kp1.rawPublicKey, "base64").length, 32);
  assert.equal(Buffer.from(kp1.nonce, "base64").length, 32);
});

test("ECDH + HKDF-SHA256 + AES-256-GCM round-trip succeeds with SPKI and raw 32-byte keys", () => {
  const sender = generateEcdhKeyPair();
  const receiver = generateEcdhKeyPair();
  const sampleFhir = JSON.stringify({
    resourceType: "Bundle",
    type: "document",
    id: "synthetic-diagnostic-report-001",
    entry: [{ resource: { resourceType: "DiagnosticReport", status: "final" } }],
  });

  const encrypted = encryptHealthInfoPayload({
    plaintext: sampleFhir,
    senderKeyPair: sender,
    receiverPublicKey: receiver.publicKey,
    receiverNonce: receiver.nonce,
    aad: "txn-123",
  });

  assert.equal(encrypted.algorithm, ABDM_CRYPTO_ALGORITHM);

  const decryptedFromSpki = decryptHealthInfoPayload({
    ciphertextB64: encrypted.ciphertextB64,
    ivB64: encrypted.ivB64,
    authTagB64: encrypted.authTagB64,
    receiverPrivateKey: receiver.privateKey,
    receiverNonce: receiver.nonce,
    senderPublicKey: encrypted.senderPublicKey,
    senderNonce: encrypted.senderNonce,
    aad: "txn-123",
  });
  assert.equal(decryptedFromSpki, sampleFhir);

  // Also works when peer provides raw 32-byte X25519 key material
  const decryptedFromRaw = decryptHealthInfoPayload({
    ciphertextB64: encrypted.ciphertextB64,
    ivB64: encrypted.ivB64,
    authTagB64: encrypted.authTagB64,
    receiverPrivateKey: receiver.privateKey,
    receiverNonce: receiver.nonce,
    senderPublicKey: sender.rawPublicKey,
    senderNonce: sender.nonce,
    aad: "txn-123",
  });
  assert.equal(decryptedFromRaw, sampleFhir);
});

test("AES-256-GCM fails closed on ciphertext, authTag, IV, or AAD tampering", () => {
  const sender = generateEcdhKeyPair();
  const receiver = generateEcdhKeyPair();
  const encrypted = encryptHealthInfoPayload({
    plaintext: '{"resourceType":"Observation"}',
    senderKeyPair: sender,
    receiverPublicKey: receiver.publicKey,
    receiverNonce: receiver.nonce,
    aad: "txn-abc",
  });

  const flipFirstByte = (b64) => {
    const buf = Buffer.from(b64, "base64");
    buf[0] ^= 0xff;
    return buf.toString("base64");
  };

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        ciphertextB64: flipFirstByte(encrypted.ciphertextB64),
        receiverPrivateKey: receiver.privateKey,
        receiverNonce: receiver.nonce,
        aad: "txn-abc",
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "DECRYPTION_FAILED",
  );

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        authTagB64: flipFirstByte(encrypted.authTagB64),
        receiverPrivateKey: receiver.privateKey,
        receiverNonce: receiver.nonce,
        aad: "txn-abc",
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "DECRYPTION_FAILED",
  );

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        ivB64: flipFirstByte(encrypted.ivB64),
        receiverPrivateKey: receiver.privateKey,
        receiverNonce: receiver.nonce,
        aad: "txn-abc",
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "DECRYPTION_FAILED",
  );

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        receiverPrivateKey: receiver.privateKey,
        receiverNonce: receiver.nonce,
        aad: "txn-wrong",
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "DECRYPTION_FAILED",
  );
});

test("decryption fails with wrong key or wrong nonce and rejects malformed crypto inputs", () => {
  const sender = generateEcdhKeyPair();
  const receiver = generateEcdhKeyPair();
  const attacker = generateEcdhKeyPair();
  const encrypted = encryptHealthInfoPayload({
    plaintext: "synthetic-fhir-bundle",
    senderKeyPair: sender,
    receiverPublicKey: receiver.publicKey,
    receiverNonce: receiver.nonce,
  });

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        receiverPrivateKey: attacker.privateKey,
        receiverNonce: receiver.nonce,
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "DECRYPTION_FAILED",
  );

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        receiverPrivateKey: receiver.privateKey,
        receiverNonce: attacker.nonce,
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "DECRYPTION_FAILED",
  );

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        receiverPrivateKey: receiver.privateKey,
        receiverNonce: "short",
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "INVALID_NONCE",
  );

  assert.throws(
    () =>
      decryptHealthInfoPayload({
        ...encrypted,
        ivB64: "AAAA",
        receiverPrivateKey: receiver.privateKey,
        receiverNonce: receiver.nonce,
      }),
    (err) => err instanceof AbdmCryptoError && err.code === "INVALID_CIPHERTEXT",
  );
});

test("AbdmAdapter rejects insecure gateway URLs and runs full MockAbdmGateway lifecycle", async () => {
  assert.throws(
    () =>
      new AbdmAdapter({
        gatewayBaseUrl: "http://dev.abdm.example",
        cmId: "sbx",
        hiuId: "mc-hiu",
        clientId: "cid",
        clientSecret: "csec",
      }),
    (err) => err instanceof AbdmAdapterError && err.code === "INVALID_CONFIG",
  );

  const mock = new MockAbdmGateway();
  const hmacSecret = "test-webhook-hmac-secret";
  const sign = (body) => crypto.createHmac("sha256", hmacSecret).update(body).digest("hex");

  const adapter = new AbdmAdapter({
    gatewayBaseUrl: "https://sandbox.abdm.example",
    cmId: "sbx",
    hiuId: "mediclarity-hiu-sbx",
    clientId: "test-client",
    clientSecret: "test-secret",
    fetchImpl: mock.createFetch(),
    signatureVerifier: ({ rawBody, signatureHeader }) => {
      if (!signatureHeader) return false;
      const expected = Buffer.from(sign(rawBody), "utf8");
      const provided = Buffer.from(signatureHeader, "utf8");
      return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
    },
  });

  // 1. Initiate consent request
  const consentReq = await adapter.requestConsent({
    patientAbhaAddress: "synthetic.patient@sbx",
    purposeCode: "CAREMGT",
    purposeText: "Lab document explanation",
    hiTypes: ["DiagnosticReport"],
    permission: {
      accessMode: "VIEW",
      dateRange: { from: "2026-01-01T00:00:00Z", to: "2026-06-01T00:00:00Z" },
      dataEraseAt: "2026-07-01T00:00:00Z",
    },
  });
  assert.equal(consentReq.status, "REQUESTED");

  const pendingStatus = await adapter.getConsentStatus(consentReq.consentRequestId);
  assert.equal(pendingStatus.status, "REQUESTED");
  assert.equal(pendingStatus.consentArtefactIds.length, 0);

  // 2. Grant consent in mock gateway and fetch artefact
  const artefactIds = mock.setConsentDecision(consentReq.consentRequestId, "GRANTED");
  assert.equal(artefactIds.length, 1);

  const grantedStatus = await adapter.getConsentStatus(consentReq.consentRequestId);
  assert.equal(grantedStatus.status, "GRANTED");

  const artefact = await adapter.fetchConsentArtefact(artefactIds[0]);
  assert.equal(artefact.status, "GRANTED");
  assert.equal(artefact.patient.id, "synthetic.patient@sbx");

  // 3. Request health info with ephemeral X25519 key material
  const hiuKeys = generateEcdhKeyPair();
  const hiAck = await adapter.requestHealthInfo({
    requestId: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    consent: { id: artefact.consentId },
    dateRange: artefact.permission.dateRange,
    dataPushUrl: "https://mediclarity.example/api/abdm/callback",
    keyMaterial: {
      cryptoAlg: "ECDH",
      curve: "Curve25519",
      dhPublicKey: {
        expiry: new Date(Date.now() + 3600_000).toISOString(),
        parameters: "Curve25519/32byte random key",
        keyValue: hiuKeys.publicKey,
      },
      nonce: hiuKeys.nonce,
    },
  });
  assert.equal(hiAck.sessionStatus, "ACKNOWLEDGED");

  // 4. Simulate HIP encrypted push callback -> verify signature -> decrypt bundle
  const syntheticBundle = JSON.stringify({
    resourceType: "Bundle",
    type: "document",
    entry: [{ resource: { resourceType: "DiagnosticReport", code: { text: "CBC" } } }],
  });
  const callbackPayload = mock.buildEncryptedCallback({
    transactionId: hiAck.transactionId,
    fhirBundleJson: syntheticBundle,
    careContextReference: "cbc-2026-06",
  });
  const rawCallback = JSON.stringify(callbackPayload);

  const verifiedPayload = await adapter.verifyAndParseCallback({
    rawBody: rawCallback,
    signatureHeader: sign(rawCallback),
  });
  const decrypted = adapter.decryptCallbackEntries({
    payload: verifiedPayload,
    receiverKeyPair: hiuKeys,
  });
  assert.equal(decrypted.length, 1);
  assert.equal(decrypted[0].careContextReference, "cbc-2026-06");
  assert.equal(decrypted[0].fhirBundleJson, syntheticBundle);

  // 5. Fail-closed callback verification on invalid signature or missing verifier
  await assert.rejects(
    () =>
      adapter.verifyAndParseCallback({
        rawBody: rawCallback,
        signatureHeader: "bad-signature",
      }),
    (err) => err instanceof AbdmAdapterError && err.code === "SIGNATURE_INVALID",
  );

  const adapterNoVerifier = new AbdmAdapter({
    gatewayBaseUrl: "https://sandbox.abdm.example",
    cmId: "sbx",
    hiuId: "mc-hiu",
    clientId: "cid",
    clientSecret: "csec",
    fetchImpl: mock.createFetch(),
  });
  await assert.rejects(
    () => adapterNoVerifier.verifyAndParseCallback({ rawBody: rawCallback }),
    (err) => err instanceof AbdmAdapterError && err.code === "SIGNATURE_INVALID",
  );

  // 6. Revoked consent blocks health info requests
  mock.setConsentDecision(consentReq.consentRequestId, "REVOKED");
  await assert.rejects(
    () =>
      adapter.requestHealthInfo({
        requestId: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        consent: { id: artefact.consentId },
        dateRange: artefact.permission.dateRange,
        dataPushUrl: "https://mediclarity.example/api/abdm/callback",
        keyMaterial: {
          cryptoAlg: "ECDH",
          curve: "Curve25519",
          dhPublicKey: {
            expiry: new Date(Date.now() + 3600_000).toISOString(),
            parameters: "Curve25519/32byte random key",
            keyValue: hiuKeys.publicKey,
          },
          nonce: hiuKeys.nonce,
        },
      }),
    (err) => err instanceof AbdmAdapterError && err.code === "GATEWAY_ERROR",
  );
});
