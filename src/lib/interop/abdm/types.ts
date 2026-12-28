// P8 T8.6 — ABDM / ABHA Sandbox Adapter Skeleton Types.
//
// Shapes represent the ABDM HIP/HIU/Consent Manager protocol at a skeleton level.
// Exact field names, API versions (v0.5 / v3), and webhook header conventions
// must be verified against the official ABDM Sandbox API documentation once
// sandbox credentials are provisioned (see docs/interop/ABDM.md).

export type AbdmConsentStatus = "REQUESTED" | "GRANTED" | "DENIED" | "REVOKED" | "EXPIRED";

export const ABDM_HEALTH_INFO_TYPES = [
  "DiagnosticReport",
  "OPConsultation",
  "DischargeSummary",
  "Prescription",
  "ImmunizationRecord",
  "HealthDocumentRecord",
  "WellnessRecord",
  "Invoice",
] as const;

export type AbdmHealthInfoType = (typeof ABDM_HEALTH_INFO_TYPES)[number];

export type AbdmKeyMaterial = {
  cryptoAlg: "ECDH";
  curve: "Curve25519";
  dhPublicKey: {
    expiry: string;
    parameters: string;
    keyValue: string;
  };
  nonce: string;
};

export type AbdmConsentRequestInput = {
  patientAbhaAddress: string;
  purposeCode: "CAREMGT" | "PATRQT" | "BTG" | "PUBHLTH";
  purposeText: string;
  hiTypes: AbdmHealthInfoType[];
  permission: {
    accessMode: "VIEW" | "STORE" | "QUERY" | "STREAM";
    dateRange: {
      from: string;
      to: string;
    };
    dataEraseAt: string;
    frequency?: {
      unit: "HOUR" | "DAY" | "WEEK" | "MONTH" | "YEAR";
      value: number;
      repeats: number;
    };
  };
  hipId?: string;
};

export type AbdmConsentRequestResult = {
  requestId: string;
  consentRequestId: string;
  status: "REQUESTED";
  requestedAt: string;
};

export type AbdmConsentStatusResult = {
  consentRequestId: string;
  status: AbdmConsentStatus;
  consentArtefactIds: string[];
  updatedAt: string;
};

export type AbdmConsentArtefact = {
  schemaVersion: string;
  consentId: string;
  status: AbdmConsentStatus;
  createdAt: string;
  purpose: {
    code: string;
    text: string;
  };
  patient: {
    id: string;
  };
  hip: {
    id: string;
    name?: string;
  };
  hiu: {
    id: string;
    name?: string;
  };
  consentManager: {
    id: string;
  };
  hiTypes: AbdmHealthInfoType[];
  permission: {
    accessMode: "VIEW" | "STORE" | "QUERY" | "STREAM";
    dateRange: {
      from: string;
      to: string;
    };
    dataEraseAt: string;
  };
  signature?: string;
};

export type AbdmHealthInfoRequest = {
  requestId: string;
  timestamp: string;
  consent: {
    id: string;
  };
  dateRange: {
    from: string;
    to: string;
  };
  dataPushUrl: string;
  keyMaterial: AbdmKeyMaterial;
};

export type AbdmHealthInfoRequestAck = {
  requestId: string;
  transactionId: string;
  sessionStatus: "REQUESTED" | "ACKNOWLEDGED";
};

export type AbdmEncryptedEntry = {
  content: string;
  iv: string;
  authTag: string;
  media: "application/fhir+json";
  checksum?: string;
  careContextReference: string;
};

export type AbdmCallbackPayload = {
  pageNumber: number;
  pageCount: number;
  transactionId: string;
  entries: AbdmEncryptedEntry[];
  keyMaterial: AbdmKeyMaterial;
};

export type AbdmSignatureVerifierInput = {
  rawBody: string;
  signatureHeader?: string;
  headers?: Record<string, string | undefined>;
};

export type AbdmSignatureVerifier = (
  input: AbdmSignatureVerifierInput,
) => Promise<boolean> | boolean;

export interface AbdmGatewayClient {
  requestConsent(input: AbdmConsentRequestInput): Promise<AbdmConsentRequestResult>;
  getConsentStatus(consentRequestId: string): Promise<AbdmConsentStatusResult>;
  fetchConsentArtefact(consentId: string): Promise<AbdmConsentArtefact>;
  requestHealthInfo(request: AbdmHealthInfoRequest): Promise<AbdmHealthInfoRequestAck>;
}
